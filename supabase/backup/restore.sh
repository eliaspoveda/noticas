#!/usr/bin/env bash
# Restores a backup written by backup.sh into a new, empty Supabase project.
# Never point it at a project that has data: it fails, or mixes the two.
#
#   supabase/backup/restore.sh <backup.tar.gz.age> <age identity file>
#
# Environment, for the project restored into:
#   SUPABASE_DB_URL      Postgres URL (session pooler for a hosted project).
#   SUPABASE_URL         https://<ref>.supabase.co
#   SUPABASE_SECRET_KEY  A secret key (sb_secret_…), to write Storage.
#   AGE                  Optional, age or rage (default: age).
#
# Afterwards, make the Vault entries again (README, Web push reminders) and
# deploy the edge functions with their secrets.
set -euo pipefail

backup=${1:?usage: restore.sh <backup.tar.gz.age> <age identity file>}
identity=${2:?usage: restore.sh <backup.tar.gz.age> <age identity file>}
: "${SUPABASE_DB_URL:?}" "${SUPABASE_URL:?}" "${SUPABASE_SECRET_KEY:?}"
age=${AGE:-age}
base_url=${SUPABASE_URL%/}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
"$age" -d -i "$identity" "$backup" | tar -C "$work" -xzf -
dir=$(find "$work" -mindepth 1 -maxdepth 1 -type d -name 'noticas-*')
[ -n "$dir" ] || { echo "Not a Noticas backup" >&2; exit 1; }

# Supabase's own Storage tables (vectors, analytics, multipart uploads) belong
# to roles that postgres can't write as, and are empty for Noticas: COPY
# blocks with no rows are dropped, so only tables with rows are written.
awk '/^COPY .* FROM stdin;$/ { held = $0; next }
     held != "" { copy = held; held = ""; if ($0 == "\\.") next; print copy }
     { print }' "$dir/data.sql" > "$dir/data-rows.sql"

# Backups from before the idempotent DO wrapper emit bare ALTER PUBLICATION
# lines that collide with the ones supabase db dump already puts in schema.sql.
awk '/^alter publication supabase_realtime add table / {
       printf "do $$ begin %s exception when duplicate_object then null; end $$;\n", $0
       next
     }
     { print }' "$dir/supabase-schemas.sql" > "$dir/supabase-schemas-safe.sql"

existing=$(psql "$SUPABASE_DB_URL" -X -At -c "select to_regclass('public.noticas_workspaces') is not null")
[ "$existing" = f ] || { echo "The project already has the Noticas tables: restore only into a new one." >&2; exit 1; }

# Triggers stay off while the data goes in, as Supabase documents, so rows
# are written as they were and nothing fires twice. Policies, auth/storage
# triggers (including noticas_hold_image_quota), realtime publication, and
# pg_cron jobs are installed AFTER Storage files are uploaded so accounts at
# image quota do not fail Storage upserts with 403 and cron jobs do not fire
# mid-restore.
psql "$SUPABASE_DB_URL" -X -q --single-transaction -v ON_ERROR_STOP=1 \
  -f "$dir/roles.sql" \
  -f "$dir/schema.sql" \
  -c 'set session_replication_role = replica' \
  -f "$dir/data-rows.sql" \
  -c 'set session_replication_role = origin' > /dev/null
echo "Restored the database." >&2

# The objects' rows came back with data.sql; this puts the files under them.
bucket_dir=$dir/storage/noticas-images
count=0
while IFS= read -r object; do
  [ -n "$object" ] || continue
  case "$object" in
    /*|*/..|../*|..|*/../*|*//*)
      echo "Refusing unsafe storage object path: $object" >&2
      exit 1
      ;;
  esac
  if [ -L "$bucket_dir/$object" ]; then
    echo "Refusing symlinked storage object: $object" >&2
    exit 1
  fi
  if [ ! -f "$bucket_dir/$object" ]; then
    echo "Warning: skipped missing picture $object." >&2
    continue
  fi
  path=$(jq -rn --arg p "$object" '$p | split("/") | map(@uri) | join("/")')
  curl -fsS --retry 3 -o /dev/null -X POST \
    -H "apikey: $SUPABASE_SECRET_KEY" -H "Authorization: Bearer $SUPABASE_SECRET_KEY" \
    -H 'x-upsert: true' -H 'Content-Type: application/octet-stream' \
    --data-binary "@$bucket_dir/$object" \
    "$base_url/storage/v1/object/noticas-images/$path"
  count=$((count + 1))
done < "$dir/storage/index.txt"
echo "Restored pictures: $count." >&2

psql "$SUPABASE_DB_URL" -X -q --single-transaction -v ON_ERROR_STOP=1 \
  -f "$dir/supabase-schemas-safe.sql" \
  -f "$dir/cron.sql" > /dev/null
echo "Restored policies, triggers, realtime publication, and cron jobs." >&2
