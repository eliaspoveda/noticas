// Prints a new VAPID key pair for the send-reminders function's secrets:
// node supabase/functions/send-reminders/generate-vapid-keys.ts
import { generateVapidKeys } from './web-push.ts';

const { publicKey, privateKey } = await generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`);
