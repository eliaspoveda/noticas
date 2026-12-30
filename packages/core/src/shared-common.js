// Shared helpers used by both `shared-lists/` and `shared-categories/`.

/** @import { PinnedMember } from './model.js' */

/**
 * Finds the pinned signing key for `ownerId` across any shared category or shared list in `workspace`.
 * @param {{ categories: Array<{ sharedCategory?: { owner?: string, signingKey?: string }, lists: Array<{ shared?: { owner?: string, signingKey?: string } }> }> }} workspace
 * @param {string} ownerId
 * @returns {string | null}
 */
export function knownOwnerSigningKey(workspace, ownerId) {
  for (const category of workspace.categories) {
    if (category.sharedCategory?.owner === ownerId && category.sharedCategory?.signingKey) {
      return category.sharedCategory.signingKey;
    }
    for (const list of category.lists) {
      if (list.shared?.owner === ownerId && list.shared?.signingKey) {
        return list.shared.signingKey;
      }
    }
  }
  return null;
}

/**
 * Collects all non-pending pinned members across every shared category and shared list in `workspace`.
 * @param {{ categories: Array<{ sharedCategory?: { members?: PinnedMember[] }, lists: Array<{ shared?: { members?: PinnedMember[] } }> }> }} workspace
 */
export function pinnedMembers(workspace) {
  return workspace.categories
    .flatMap(category => [
      ...(category.sharedCategory?.members ?? []),
      ...category.lists.flatMap(list => list.shared?.members ?? []),
    ])
    .filter(member => !member.pending);
}
