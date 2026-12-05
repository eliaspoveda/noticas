// The encrypted image files an account's deletion takes with it. Files are not rows, so no cascade reaches them:
// they are removed before the account is.
//
// An account's images sit in a folder named for the account. Each shared list it owns has a folder too, named for
// the list, holding the pictures of everyone on it; the list goes with its owner, so that folder goes as well.

// The parts of the service-role client this needs.
type Folder = {
  list(folder: string, options: { limit: number }): Promise<{ data: { name: string }[] | null, error: { message: string } | null }>,
  remove(paths: string[]): Promise<{ error: { message: string } | null }>,
};
type Lists = { data: { id: string }[] | null, error: { code?: string, message: string } | null };
export type Admin = {
  from(table: 'noticas_shared_lists'): { select(columns: 'id'): { eq(column: 'owner_id', owner: string): PromiseLike<Lists> } },
  storage: { from(bucket: 'noticas-images'): Folder },
};

// Removes every file in one folder of the images bucket.
async function emptyFolder(bucket: Folder, folder: string) {
  for (;;) {
    const { data, error } = await bucket.list(folder, { limit: 1000 });
    if (error || !data) {
      console.error('Listing the account images failed', error?.message);
      return false;
    }
    if (!data.length) return true;
    const { error: removeError } = await bucket.remove(data.map(file => `${folder}/${file.name}`));
    if (removeError) {
      console.error('Removing the account images failed', removeError.message);
      return false;
    }
  }
}

// Removes the files in the account's own folder and in the folder of each shared list it owns. Returns false when
// anything could not be listed or removed, so the account stays and a retry finds whatever is left.
export async function removeAccountImages(admin: Admin, owner: string) {
  const { data: lists, error } = await admin.from('noticas_shared_lists').select('id').eq('owner_id', owner);
  // A database from before shared lists has no such table, and so no list folders.
  const missingTable = error?.code === '42P01' || error?.code === 'PGRST205';
  if (error && !missingTable) {
    console.error('Listing the account’s shared lists failed', error.message);
    return false;
  }
  const bucket = admin.storage.from('noticas-images');
  for (const folder of [...(lists ?? []).map(list => list.id), owner]) {
    if (!await emptyFolder(bucket, folder)) return false;
  }
  return true;
}
