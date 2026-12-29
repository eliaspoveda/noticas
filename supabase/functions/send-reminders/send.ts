import type { PushSubscriptionKeys, VapidKeys } from './web-push.ts';
import { sendPush } from './web-push.ts';

export type DueReminder = { user_id: string, id: string, due_ms: number, payload: string };
export type Subscription = PushSubscriptionKeys & { user_id: string };
export type Store = {
  claim(limit: number): Promise<DueReminder[]>,
  subscriptions(users: string[]): Promise<Subscription[]>,
  forget(endpoints: string[]): Promise<void>,
  release(reminders: { user_id: string, id: string }[]): Promise<void>,
};

// A reminder that comes more than an hour late, for example after an outage, is dropped. Until
// then, one the push service couldn't take for a passing reason is tried again on the next run.
export const LATE_LIMIT_MS = 60 * 60 * 1000;
const BATCH = 500;
const PARALLEL = 20;
// No response, too many requests, or a push service error.
const passing = (status: number) => status === 0 || status === 429 || status >= 500;

/** The push message a service worker receives. The payload stays encrypted with the workspace key. */
export function reminderMessage(reminder: DueReminder): string {
  return JSON.stringify({ v: 1, owner: reminder.user_id, id: reminder.id, due: reminder.due_ms, payload: reminder.payload });
}

async function inParallel<T>(items: T[], run: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}

/** Sends every due reminder to its account's browsers until none are left or the time is up. */
export async function sendDueReminders(store: Store, vapid: VapidKeys,
  { now = () => Date.now(), deadline = now() + 40000, send = sendPush } = {}) {
  const result = { reminders: 0, late: 0, sent: 0, failed: 0, forgotten: 0, retrying: 0 };
  // Released only after this run, so it doesn't claim them again right away.
  const retry = new Set<DueReminder>();
  try {
    while (now() < deadline) {
      const due = await store.claim(BATCH);
      const fresh = due.filter(reminder => now() - reminder.due_ms <= LATE_LIMIT_MS);
      result.reminders += fresh.length;
      result.late += due.length - fresh.length;
      if (fresh.length) {
        let subscriptions: Subscription[];
        try {
          subscriptions = await store.subscriptions([...new Set(fresh.map(reminder => reminder.user_id))]);
        } catch (error) {
          for (const reminder of fresh) retry.add(reminder);
          throw error;
        }
        const byUser = Map.groupBy(subscriptions, subscription => subscription.user_id);
        const deliveries = fresh.flatMap(reminder => (byUser.get(reminder.user_id) ?? []).map(subscription => ({ reminder, subscription })));
        const gone = new Set<string>();
        await inParallel(deliveries, async ({ reminder, subscription }) => {
          if (gone.has(subscription.endpoint)) return;
          // Topic lets the push service replace an undelivered copy of the same reminder.
          const status = await send(subscription, reminderMessage(reminder), vapid,
            { ttl: 86400, urgency: 'high', topic: reminder.id.slice(0, 32) }).catch(() => 0);
          if (status >= 200 && status < 300) result.sent++;
          else if (status === 404 || status === 410) gone.add(subscription.endpoint);
          else {
            result.failed++;
            // Browsers that already got it replace the repeat silently: it has the same tag.
            if (passing(status)) retry.add(reminder);
          }
        });
        if (gone.size) {
          await store.forget([...gone]);
          result.forgotten += gone.size;
        }
      }
      if (due.length < BATCH) break;
    }
  } finally {
    if (retry.size) {
      await store.release([...retry].map(({ user_id, id }) => ({ user_id, id })));
      result.retrying = retry.size;
    }
  }
  return result;
}
