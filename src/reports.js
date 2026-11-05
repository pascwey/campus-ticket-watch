import {
  collection, doc, query, where, orderBy, limit, onSnapshot,
  writeBatch, serverTimestamp, increment, deleteDoc, getDoc, Timestamp,
} from 'firebase/firestore';
import { db, auth, NOTIFY_URL } from './firebase.js';
import { REPORT_TTL_MS, NOTE_MAX, REPORT_TYPES } from './config.js';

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

/** The rate-limit doc holds the time of this user's last report. */
export async function getLastReportAt(uid) {
  const snap = await getDoc(doc(db, 'limits', uid));
  return snap.exists() ? snap.data().lastReportAt?.toMillis?.() ?? 0 : 0;
}

/**
 * Creates a report and updates the user's rate-limit doc in one atomic batch.
 * firestore.rules rejects the whole batch if the last report was < 5 min ago.
 */
export async function createReport({ type, note, lat, lng }) {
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
  });
  batch.set(doc(db, 'limits', uid), { lastReportAt: serverTimestamp(), lastReportId: reportRef.id });
  await batch.commit();

  notifyNearby(reportRef.id); // fire-and-forget
  return reportRef.id;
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

export async function hasConfirmed(reportId) {
  const snap = await getDoc(doc(db, 'reports', reportId, 'confirms', auth.currentUser.uid));
  return snap.exists();
}

/** "Still here": one confirmation per user per report. */
export async function confirmReport(reportId) {
  const uid = auth.currentUser.uid;
  const reportRef = doc(db, 'reports', reportId);
  const batch = writeBatch(db);
  batch.set(doc(reportRef, 'confirms', uid), { at: serverTimestamp() });
  batch.update(reportRef, { confirmCount: increment(1), lastConfirmedAt: serverTimestamp() });
  await batch.commit();
}

export function deleteReport(reportId) {
  return deleteDoc(doc(db, 'reports', reportId));
}
