/**
 * Coordinator callback interface passed from `createSharedLists` to `createSharedCategories`.
 *
 * @import { Item, List, PointerReminder, SharedListContent, Workspace } from '../model.js'
 * @import { ListEntry, Notice, Pointer } from '../shared-lists/state.js'
 *
 * @typedef {object} SharedListsCoordinator
 * @property {(change: (workspace: Workspace) => Workspace | null) => boolean} edit
 * @property {() => void} tell
 * @property {(message: Notice) => void} say
 * @property {(sharedId: string) => ListEntry | undefined} listEntry
 * @property {(sharedId: string, categoryId?: string | null) => ListEntry} openList
 * @property {(sharedId: string, started: Item[], items: Item[]) => void} carry
 * @property {(list: List) => SharedListContent} contentOf
 * @property {(tasks: Item[]) => Record<string, PointerReminder>} ownReminders
 * @property {(workspace: Workspace, pointer: Pointer, content: SharedListContent) => { list: List, renamed: boolean }} listOfOwn
 * @property {(code: string, cause?: unknown) => Error} error
 */

/**
 * Resolves the coordinator from `env`: supports both `{ ...config, coordinator }`
 * and legacy flat `env` calls where callbacks live directly on `env`.
 *
 * @param {{ coordinator?: SharedListsCoordinator } & Partial<SharedListsCoordinator>} env
 * @returns {SharedListsCoordinator}
 */
export function resolveCoordinator(env) {
  return env.coordinator ?? /** @type {SharedListsCoordinator} */ (env);
}
