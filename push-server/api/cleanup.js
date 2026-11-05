// GET /api/cleanup — run daily by Vercel Cron (see vercel.json).
// Vercel sends "Authorization: Bearer $CRON_SECRET" when CRON_SECRET is set.
import { db } from '../lib/firebase.js';
import { cleanupExpired } from '../lib/shared.js';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    let total = { reports: 0, confirms: 0 };
    for (let i = 0; i < 10; i++) {
      const r = await cleanupExpired(db, { limit: 200 });
      total = { reports: total.reports + r.reports, confirms: total.confirms + r.confirms };
      if (r.reports === 0 && r.confirms === 0) break;
    }
    return res.status(200).json({ deleted: total });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Cleanup failed' });
  }
}
