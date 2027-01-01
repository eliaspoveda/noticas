#!/usr/bin/env bash
# Writes one encrypted backup of the Noticas Supabase project: the database
# (roles, schema, data), the Storage policies and Noticas triggers on
# Supabase's own tables, the pg_cron jobs and every picture in Storage.
#
#   supabase/backup/backup.sh <output directory>
#
# Environment:
#   SUPABASE_DB_URL       Postgres URL. For the hosted project, the session
#                         pooler URL, since the direct host is IPv6 only.
#   SUPABASE_URL          https://<ref>.supabase.co
#   SUPABASE_SECRET_KEY   A secret key (sb_secret_…), to read Storage.
#   BACKUP_AGE_RECIPIENT  The age public key (age1…) the backup is encrypted to.
#   SUPABASE_CLI          Optional, the Supabase CLI to run (default: supabase).
#   AGE                   Optional, age or rage (default: age).
#
# Prints the path of the file it wrote.
set -euo pipefail

out_dir=${1:?usage: backup.sh <output directory>}
: "${SUPABASE_DB_URL:?}" "${SUPABASE_URL:?}" "${SUPABASE_SECRET_KEY:?}" "${BACKUP_AGE_RECIPIENT:?}"
supabase=${SUPABASE_CLI:-supabase}
age=${AGE:-age}
base_url=${SUPABASE_URL%/}
bucket=noticas-images

name=noticas-$(date -u +%Y%m%d-%H%M%S)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dir=$work/$name
mkdir -p "$dir/storage"

# The three dumps Supabase documents for restoring into a new project.
"$supabase" db dump --remote="$SUPABASE_DB_URL" -f "$dir/roles.sql" --role-only >&2
"$supabase" db dump --remote="$SUPABASE_DB_URL" -f "$dir/schema.sql" >&2
"$supabase" db dump --remote="$SUPABASE_DB_URL" -f "$dir/data.sql" --use-copy --data-only >&2

# pg_cron jobs are in no dump. Their commands read secrets from Vault, which
# is not backed up: a new project needs its Vault entries made again.
psql "$SUPABASE_DB_URL" -X -q -At -v ON_ERROR_STOP=1 -c "
  select format('select cron.schedule(%L, %L, %L);', jobname, schedule, command)
  from cron.job order by jobid" > "$dir/cron.sql"

# The schema dump leaves out Supabase's own schemas, and with them what the
# migrations add there: the Storage policies that let people read their
# pictures, and Noticas triggers on auth.users and storage.objects.
psql "$SUPABASE_DB_URL" -X -q -At -v ON_ERROR_STOP=1 -c "set search_path = ''" -c "
  select format('create policy %I on %I.%I as %s for %s to %s%s%s;',
    policyname, schemaname, tablename, permissive, cmd,
    (select string_agg(quote_ident(r), ', ') from unnest(roles) r),
    coalesce(' using (' || qual || ')', ''),
    coalesce(' with check (' || with_check || ')', ''))
  from pg_policies where schemaname = 'storage'
  union all
  select pg_get_triggerdef(t.oid) || ';'
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_proc p on p.oid = t.tgfoid
  where not t.tgisinternal
    and c.relnamespace::regnamespace::text in ('auth', 'storage')
    and p.pronamespace::regnamespace::text not in ('auth', 'storage')
  union all
  select format('do %L;', format(
    'begin alter publication supabase_realtime add table %I.%I%s; exception when duplicate_object then null; end',
    pt.schemaname,
    pt.tablename,
    case when pr.prattrs is not null then
      ' (' || (select string_agg(quote_ident(a), ', ') from unnest(pt.attnames) a) || ')'
    else '' end))
  from pg_publication_tables pt
  join pg_publication p on p.pubname = pt.pubname
  join pg_namespace n on n.nspname = pt.schemaname
  join pg_class c on c.relnamespace = n.oid and c.relname = pt.tablename
  join pg_publication_rel pr on pr.prpubid = p.oid and pr.prrelid = c.oid
  where pt.pubname = 'supabase_realtime' order by 1" > "$dir/supabase-schemas.sql"

# Pictures. The database holds only their metadata. They are already
# encrypted on the device, so they are kept as they are.
psql "$SUPABASE_DB_URL" -X -q -At -v ON_ERROR_STOP=1 \
  -c "select name from storage.objects where bucket_id = '$bucket' order by name" > "$dir/storage/index.txt"
count=0
while IFS= read -r object; do
  [ -n "$object" ] || continue
  case "$object" in
    /*|*/..|../*|..|*/../*|*//*)
      echo "Refusing unsafe storage object path: $object" >&2
      exit 1
      ;;
  esac
  path=$(jq -rn --arg p "$object" '$p | split("/") | map(@uri) | join("/")')
  target=$dir/storage/$bucket/$object
  mkdir -p "$(dirname "$target")"
  http_code=$(curl -sS --retry 3 -o "$target" -w '%{http_code}' \
    -H "apikey: $SUPABASE_SECRET_KEY" -H "Authorization: Bearer $SUPABASE_SECRET_KEY" \
    "$base_url/storage/v1/object/$bucket/$path")
  if [ "$http_code" = "404" ]; then
    rm -f "$target"
    echo "Warning: skipped deleted storage object $object." >&2
    continue
  fi
  if [ "$http_code" -lt 200 ] || [ "$http_code" -ge 300 ]; then
    rm -f "$target"
    echo "Failed to download storage object $object (HTTP $http_code)." >&2
    exit 1
  fi
  count=$((count + 1))
done < "$dir/storage/index.txt"

for file in roles.sql schema.sql data.sql; do
  [ -s "$dir/$file" ] || { echo "$file is empty" >&2; exit 1; }
done
grep -q '^COPY "public"."noticas_workspaces"' "$dir/data.sql" || { echo "data.sql has no workspaces" >&2; exit 1; }
echo "Dumped the database and pictures: $count." >&2

mkdir -p "$out_dir"
file=$out_dir/$name.tar.gz.age
staged=$work/$name.tar.gz.age
tar -C "$work" -czf - "$name" | "$age" -r "$BACKUP_AGE_RECIPIENT" -o "$staged"
mv "$staged" "$file"
echo "$file"
