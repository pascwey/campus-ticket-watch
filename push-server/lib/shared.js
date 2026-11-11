import { Timestamp } from 'firebase-admin/firestore';

// Keep in sync with src/config.js and firestore.rules.
export const REPORT_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_ALERT_RADIUS_M = 3000;
export const GONE_THRESHOLD = 2;

/** Same rule as src/reports.js isGone(): enough "Gone" votes, and the latest vote was "Gone". */
export function isGone(r) {
  const gone = r.lastGoneAt?.toMillis?.() ?? 0;
  const here = r.lastConfirmedAt?.toMillis?.() ?? 0;
  return (r.goneCount || 0) >= GONE_THRESHOLD && gone > here;
}
export const REPORT_TYPES = {
  enforcement: { label: 'Enforcement here now' },
  tickets: { label: 'Tickets on cars' },
  clear: { label: 'Looks clear' },
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** CORS: only the app's own origins may call these functions from a browser. */
export function applyCors(req, res) {
  const allowed = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = req.headers.origin;
  if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    return true;
  }
  return !origin; // server-to-server calls have no Origin header
}

/** Deletes expired reports (and their confirmations) plus orphaned confirmations. */
export async function cleanupExpired(db, { limit = 100 } = {}) {
  const cutoff = Timestamp.fromMillis(Date.now() - REPORT_TTL_MS);
  const expired = await db.collection('reports').where('createdAt', '<', cutoff).limit(limit).get();
  for (const doc of expired.docs) await db.recursiveDelete(doc.ref);

  // Reports the community marked "Gone".
  const voted = await db.collection('reports').where('goneCount', '>=', GONE_THRESHOLD).limit(limit).get();
  const gone = voted.docs.filter((d) => isGone(d.data()));
  for (const doc of gone) await db.recursiveDelete(doc.ref);

  // Confirmations left behind when an owner deleted their report.
  const orphans = await db.collectionGroup('confirms').where('at', '<', cutoff).limit(limit).get();
  if (!orphans.empty) {
    const batch = db.batch();
    orphans.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return { reports: expired.size + gone.length, confirms: orphans.size };
}
