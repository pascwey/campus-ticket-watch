import {
  collection, doc, query, where, orderBy, limit, onSnapshot,
  writeBatch, serverTimestamp, increment, deleteDoc, getDoc, getDocs, updateDoc, Timestamp,
} from 'firebase/firestore';
import { db, auth, NOTIFY_URL } from './firebase.js';
import {
  REPORT_TTL_MS, NOTE_MAX, REPORT_TYPES, GONE_THRESHOLD, BURST_MAX, BURST_WINDOW_MS, MIN_GAP_MS, EDIT_WINDOW_MS,
} from './config.js';

const reportsCol = () => collection(db, 'reports');

function toReport(snap) {
  // 'estimate' fills in pending server timestamps with the local clock.
  const d = snap.data({ serverTimestamps: 'estimate' });
  return {
    id: snap.id,
    uid: d.uid,
    type: d.type,
    note: d.note || '',
    lat: d.lat,
    lng: d.lng,
    createdAt: d.createdAt?.toMillis?.() ?? Date.now(),
    confirmCount: d.confirmCount || 0,
    lastConfirmedAt: d.lastConfirmedAt?.toMillis?.() ?? null,
    goneCount: d.goneCount || 0,
    editedAt: d.editedAt?.toMillis?.() ?? null,
    lastGoneAt: d.lastGoneAt?.toMillis?.() ?? null,
    pending: snap.metadata.hasPendingWrites,
  };
}

/** Live list of reports from the last 2 hours. */
export function watchReports(callback, onError) {
  const cutoff = Timestamp.fromMillis(Date.now() - REPORT_TTL_MS);
  const q = query(reportsCol(), where('createdAt', '>', cutoff), orderBy('createdAt', 'desc'), limit(300));
  return onSnapshot(
    q,
    { includeMetadataChanges: false },
    (snap) => callback(snap.docs.map(toReport)),
    onError,
  );
}

export function isExpired(report, now = Date.now()) {
  return now - report.createdAt >= REPORT_TTL_MS;
}

/**
 * Cleared by the community: enough "Gone" votes, and the latest vote was "Gone"
 * (a "Still here" after the gone votes keeps it alive). Same logic runs server-side
 * in push-server/lib/shared.js to delete these reports.
 */
export function isGone(report) {
  return report.goneCount >= GONE_THRESHOLD && (report.lastGoneAt ?? 0) > (report.lastConfirmedAt ?? 0);
}

export function isLive(report, now = Date.now()) {
  return !isExpired(report, now) && !isGone(report);
}

/** This user's rate-limit state: { windowStart (Timestamp|null), count, lastReportAt (ms) }. */
export async function getLimits(uid) {
  const snap = await getDoc(doc(db, 'limits', uid));
  if (!snap.exists()) return { windowStart: null, count: 0, lastReportAt: 0 };
  const d = snap.data();
  return { windowStart: d.windowStart ?? null, count: d.count || 0, lastReportAt: d.lastReportAt?.toMillis?.() ?? 0 };
}

const windowOver = (lim, now) => !lim?.windowStart || now > lim.windowStart.toMillis() + BURST_WINDOW_MS;

/** Earliest time (ms) the next report is allowed; 0 = now. Mirrors firestore.rules. */
export function nextAllowedAt(lim, now = Date.now()) {
  if (!lim || !lim.lastReportAt) return 0;
  const gap = lim.lastReportAt + MIN_GAP_MS;
  if (!windowOver(lim, now) && lim.count >= BURST_MAX) return Math.max(gap, lim.windowStart.toMillis() + BURST_WINDOW_MS + 1000);
  return gap;
}

/** Why the user has to wait: 'gap' (30 s between reports) or 'burst' (3 per 15 min). */
export function waitReason(lim, now = Date.now()) {
  return !windowOver(lim, now) && lim?.count >= BURST_MAX ? 'burst' : 'gap';
}

/** Can the owner still fix this report? (rules: 10 min, nobody has voted yet) */
export function isEditable(r, uid, now = Date.now()) {
  return r.uid === uid && now - r.createdAt < EDIT_WINDOW_MS && !r.confirmCount && !r.goneCount && !r.pending;
}

/**
 * Creates a report and updates the user's rate-limit doc in one atomic batch.
 * firestore.rules rejects the whole batch if it breaks the limit (3 per 15 min, 30 s apart).
 *
 * The write is applied locally right away; `committed` settles when the server
 * confirms (or rejects) it. Offline, that can take until the connection is back,
 * so callers shouldn't block the UI on it forever.
 */
export function createReport({ type, note, lat, lng, limits }) {
  const uid = auth.currentUser.uid;
  if (!REPORT_TYPES[type]) throw new Error('Pick what you saw.');
  const cleanNote = (note || '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);

  const reportRef = doc(reportsCol());
  const batch = writeBatch(db);
  batch.set(reportRef, {
    uid,
    type,
    note: cleanNote,
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    createdAt: serverTimestamp(),
    confirmCount: 0,
    goneCount: 0,
  });
  // Continue the current 15-minute window, or start a new one (the rules check this).
  const now = Date.now();
  const window = windowOver(limits, now)
    ? { windowStart: serverTimestamp(), count: 1 }
    : { windowStart: limits.windowStart, count: limits.count + 1 };
  batch.set(doc(db, 'limits', uid), { lastReportAt: serverTimestamp(), lastReportId: reportRef.id, ...window });
  const committed = batch.commit().then(() => {
    notifyNearby(reportRef.id); // fire-and-forget, once the server has it
    return reportRef.id;
  });
  return { id: reportRef.id, committed };
}

/** Ask the Vercel function to push this report to nearby subscribers. */
async function notifyNearby(reportId) {
  if (!NOTIFY_URL) return;
  try {
    const token = await auth.currentUser.getIdToken();
    const res = await fetch(NOTIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reportId }),
    });
    if (!res.ok) console.warn('notify failed', res.status, await res.text());
  } catch (err) {
    console.warn('notify error', err);
  }
}

/** This user's vote on a report: 'here', 'gone' or null. */
export async function myVote(reportId) {
  const snap = await getDoc(doc(db, 'reports', reportId, 'confirms', auth.currentUser.uid));
  return snap.exists() ? snap.data().vote || 'here' : null;
}

/** "Still here" or "Gone": one vote per user per report (enforced by the rules). */
export async function voteReport(reportId, vote) {
  if (vote !== 'here' && vote !== 'gone') throw new Error('bad vote');
  const uid = auth.currentUser.uid;
  const reportRef = doc(db, 'reports', reportId);
  const batch = writeBatch(db);
  batch.set(doc(reportRef, 'confirms', uid), { at: serverTimestamp(), vote });
  batch.update(reportRef, vote === 'here'
    ? { confirmCount: increment(1), lastConfirmedAt: serverTimestamp() }
    : { goneCount: increment(1), lastGoneAt: serverTimestamp() });
  return batch.commit(); // resolves when the server confirms
}

/** Emulator-only: delete every report the signed-in user owns (test clean-up). */
export async function devDeleteMyReports() {
  if (import.meta.env.VITE_USE_EMULATORS !== 'true') throw new Error('devDeleteMyReports is emulator-only');
  const snap = await getDocs(query(reportsCol(), where('uid', '==', auth.currentUser.uid)));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  return snap.size;
}

/** Owner fixes their report. Resolves when the server confirms. */
export function updateReport(reportId, { type, note, lat, lng }) {
  if (!REPORT_TYPES[type]) throw new Error('Pick what you saw.');
  return updateDoc(doc(db, 'reports', reportId), {
    type,
    note: (note || '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX),
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    editedAt: serverTimestamp(),
  });
}

export function deleteReport(reportId) {
  return deleteDoc(doc(db, 'reports', reportId));
}
