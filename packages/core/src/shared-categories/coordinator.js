/**
 * Coordinator callback interface passed from `createSharedLists` to `createSharedCategories`.
 *
 * @typedef {object} SharedListsCoordinator
 * @property {(change: (workspace: any) => any) => boolean} edit
 * @property {() => void} tell
 * @property {(message: any) => void} say
 * @property {(sharedId: string) => any} listEntry
 * @property {(sharedId: string, categoryId?: string | null) => any} openList
 * @property {(sharedId: string, started: any[], items: any[]) => void} carry
 * @property {(list: any) => any} contentOf
 * @property {(tasks: any[]) => Record<string, any>} ownReminders
 * @property {(workspace: any, pointer: any, content: any) => { list: any, renamed: boolean }} listOfOwn
 * @property {(code: string, cause?: any) => Error} error
 */

/**
 * Resolves the coordinator from `env`: supports both `{ ...config, coordinator }`
 * and legacy flat `env` calls where callbacks live directly on `env`.
 *
 * @param {any} env
 * @returns {SharedListsCoordinator}
 */
export function resolveCoordinator(env) {
  return env.coordinator ?? env;
}
