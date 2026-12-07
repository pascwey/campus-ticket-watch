import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

// The service account key lives ONLY in the Vercel environment variable
// FIREBASE_SERVICE_ACCOUNT_BASE64 (base64 of the JSON key file). Never commit it.
function credentials() {
  const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (!b64) throw new Error('FIREBASE_SERVICE_ACCOUNT_BASE64 is not set');
  return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
}

// Local tests run against the Firestore emulator (never set on Vercel).
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const serviceAccount = emulated ? null : credentials();
export const projectId = emulated ? process.env.GCLOUD_PROJECT || 'demo-ticket-watch' : serviceAccount.project_id;

const app = getApps()[0] || (emulated
  ? initializeApp({ projectId })
  : initializeApp({ credential: cert(serviceAccount), projectId }));

export const db = getFirestore(app);
// messaging.send/sendEach use the FCM HTTP v1 API (projects/{id}/messages:send).
export const messaging = getMessaging(app);
