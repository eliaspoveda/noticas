/**
 * @typedef {object} AndroidPlatform What the Android app offers a board that runs inside it.
 * @property {(kind?: string) => boolean} androidHaptic
 * @property {(backup: string | Uint8Array, filename: string, onSaved?: () => void) => boolean} exportToFiles
 * @property {(handler: (taskId: string) => void) => void} onOpenTask
 * @property {(handler: (actions: unknown[]) => string[]) => void} onReminderActions
 * @property {(enabled: boolean) => boolean} overlayKeyboard
 * @property {(canPull: (x: number, y: number) => boolean, refresh: () => Promise<unknown> | void) => void} readyForRefresh
 * @property {(handler: import('./reminders-and-shares-bridge.js').ReceiveShare) => void} readyForShares
 * @property {() => boolean} requestNotifications
 * @property {(reminders: unknown[]) => void} scheduleReminders
 * @property {(targets: { id: string, label: string, longLabel: string }[]) => void} setShareTargets
 */

export const isAndroid = globalThis.document?.documentElement?.dataset?.platform === 'android';
// The phone layout: narrow windows, and phones turned sideways, which are wider but too short for the desktop one.
// Keep in step with the same query in styles.css.
export const phoneLayout = '(width <= 720px), ((pointer: coarse) and (height <= 540px))';
