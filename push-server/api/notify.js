// POST /api/notify  { reportId }   Authorization: Bearer <Firebase ID token>
// Sends a push alert about a just-created report to every subscriber whose
// alert spot is within their chosen radius. Each report can notify only once.
import { FieldValue } from 'firebase-admin/firestore';
import { geohashQueryBounds, distanceBetween } from 'geofire-common';
import { auth, db, messaging } from '../lib/firebase.js';
import { HttpError, applyCors, cleanupExpired, MAX_ALERT_RADIUS_M, REPORT_TYPES } from '../lib/shared.js';

const FRESH_MS = 10 * 60 * 1000; // only brand-new reports can trigger alerts
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

export default async function handler(req, res) {
  const corsOk = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(corsOk ? 204 : 403).end();
  if (!corsOk) return res.status(403).json({ error: 'Origin not allowed' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });

  try {
    const uid = await verifyUser(req);
    const reportId = req.body?.reportId;
    if (typeof reportId !== 'string' || !/^[A-Za-z0-9]{1,40}$/.test(reportId)) {
      throw new HttpError(400, 'Invalid reportId');
    }

    const report = await claimReport(reportId, uid);
    if (!report) return res.status(200).json({ sent: 0, alreadyNotified: true });

    const result = await sendAlerts(reportId, report);
    cleanupExpired(db, { limit: 20 }).catch((err) => console.warn('cleanup failed', err));
    return res.status(200).json(result);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    return res.status(status).json({ error: status === 500 ? 'Server error' : err.message });
  }
}

async function verifyUser(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) throw new HttpError(401, 'Missing ID token');
  try {
    return (await auth.verifyIdToken(m[1])).uid;
  } catch {
    throw new HttpError(401, 'Invalid ID token');
  }
}

/** Marks the report as notified (atomically) and returns it, or null if already done. */
function claimReport(reportId, uid) {
  const ref = db.collection('reports').doc(reportId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(404, 'Report not found');
    const r = snap.data();
    if (r.uid !== uid) throw new HttpError(403, 'Not your report');
    if (r.notifiedAt) return null;
    if (!r.createdAt || Date.now() - r.createdAt.toMillis() > FRESH_MS) throw new HttpError(410, 'Report too old');
    tx.update(ref, { notifiedAt: FieldValue.serverTimestamp() });
    return r;
  });
}

async function findRecipients(report) {
  const center = [report.lat, report.lng];
  const bounds = geohashQueryBounds(center, MAX_ALERT_RADIUS_M);
  const snaps = await Promise.all(
    bounds.map(([start, end]) =>
      db.collection('subscribers').orderBy('geohash').startAt(start).endAt(end).get(),
    ),
  );
  const recipients = new Map(); // uid -> { tokens, distance }
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      if (doc.id === report.uid || recipients.has(doc.id)) continue; // don't alert the reporter
      const s = doc.data();
      if (!Array.isArray(s.tokens) || s.tokens.length === 0) continue;
      const meters = distanceBetween([s.lat, s.lng], center) * 1000;
      if (meters <= s.radius) recipients.set(doc.id, { tokens: s.tokens, meters });
    }
  }
  return recipients;
}

async function sendAlerts(reportId, report) {
  const recipients = await findRecipients(report);
  const t = REPORT_TYPES[report.type] || REPORT_TYPES.enforcement;

  const messages = [];
  const owners = []; // parallel to messages: [uid, token]
  for (const [uid, { tokens, meters }] of recipients) {
    const dist = meters < 50 ? 'right at' : `${Math.round(meters / 10) * 10} m from`;
    const body = `${dist} your alert spot` + (report.note ? ` · “${report.note}”` : '');
    for (const token of tokens) {
      messages.push({
        token,
        // Data-only: the service worker builds the notification itself.
        data: { title: `${t.emoji} ${t.label}`, body, reportId, type: report.type, url: `/?report=${reportId}` },
        webpush: { headers: { Urgency: 'high', TTL: '1800' } },
      });
      owners.push([uid, token]);
    }
  }

  let sent = 0;
  const dead = new Map(); // uid -> [tokens]
  for (let i = 0; i < messages.length; i += 500) {
    const batch = await messaging.sendEach(messages.slice(i, i + 500));
    batch.responses.forEach((r, j) => {
      if (r.success) return sent++;
      const code = r.error?.code;
      if (DEAD_TOKEN_CODES.has(code)) {
        const [uid, token] = owners[i + j];
        dead.set(uid, [...(dead.get(uid) || []), token]);
      } else {
        console.warn('FCM send failed:', code, r.error?.message);
      }
    });
  }

  // Forget tokens that FCM says are gone (uninstalled, permission revoked, etc.).
  await Promise.all(
    [...dead].map(([uid, tokens]) =>
      db.collection('subscribers').doc(uid).update({ tokens: FieldValue.arrayRemove(...tokens) }),
    ),
  );

  return { recipients: recipients.size, sent, removedTokens: [...dead.values()].flat().length };
}
