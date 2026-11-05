// Push alert subscription: FCM token + the user's private alert spot and radius,
// stored in subscribers/{uid}. The Vercel function reads these to decide who to alert.
import { getMessaging, getToken, deleteToken, onMessage, isSupported } from 'firebase/messaging';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import { app, db, VAPID_KEY } from './firebase.js';
import { CAMPUS, DEFAULT_RADIUS_M } from './config.js';
import { registerServiceWorker, isIOS, isStandalone } from './pwa.js';

const TOKEN_KEY = 'ctw.fcmToken';
let messaging = null;

function storedToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function storeToken(t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {}
}

/** Can this browser receive web push? Returns { ok, reason }. */
export async function pushSupport() {
  const basics = 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  if (!basics || !(await isSupported().catch(() => false))) {
    return { ok: false, reason: isIOS && !isStandalone ? 'ios-not-installed' : 'unsupported' };
  }
  if (!VAPID_KEY) return { ok: false, reason: 'not-configured' };
  if (Notification.permission === 'denied') return { ok: false, reason: 'denied' };
  return { ok: true };
}

function getMsg() {
  if (!messaging) messaging = getMessaging(app);
  return messaging;
}

export function defaultSettings() {
  return { lat: CAMPUS.lat, lng: CAMPUS.lng, radius: DEFAULT_RADIUS_M, tokens: [] };
}

export async function loadSettings(uid) {
  const snap = await getDoc(doc(db, 'subscribers', uid));
  if (!snap.exists()) return { ...defaultSettings(), exists: false };
  const d = snap.data();
  return { lat: d.lat, lng: d.lng, radius: d.radius, tokens: d.tokens || [], exists: true };
}

export async function saveSettings(uid, s) {
  const data = {
    lat: Number(s.lat.toFixed(6)),
    lng: Number(s.lng.toFixed(6)),
    geohash: geohashForLocation([s.lat, s.lng], 10),
    radius: Math.round(s.radius),
    tokens: [...new Set(s.tokens)].slice(-10),
    updatedAt: serverTimestamp(),
  };
  await setDoc(doc(db, 'subscribers', uid), data);
  return { ...s, tokens: data.tokens, exists: true };
}

/** Is push active for this user on this device? */
export function isEnabledHere(settings) {
  const t = storedToken();
  return Boolean(t && settings.tokens.includes(t) && 'Notification' in window && Notification.permission === 'granted');
}

/** Must be called from a click handler (browsers require a user gesture). */
export async function enableAlerts(uid, settings) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? 'Notifications are blocked. Allow them in your browser’s site settings.'
      : 'Notification permission was not granted.');
  }
  const registration = await registerServiceWorker();
  if (!registration) throw new Error('Service worker failed to start.');
  await navigator.serviceWorker.ready;
  const token = await getToken(getMsg(), { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error('Could not get a push token.');
  const old = storedToken();
  storeToken(token);
  const tokens = settings.tokens.filter((t) => t !== old && t !== token).concat(token);
  return saveSettings(uid, { ...settings, tokens });
}

export async function disableAlerts(uid, settings) {
  const token = storedToken();
  try {
    if (token) await deleteToken(getMsg());
  } catch (err) {
    console.warn('deleteToken failed', err);
  }
  storeToken(null);
  return saveSettings(uid, { ...settings, tokens: settings.tokens.filter((t) => t !== token) });
}

/** Show pushes that arrive while the app is open (the service worker handles the rest). */
export function onForegroundAlert(callback) {
  return isSupported().then((ok) => (ok && VAPID_KEY ? onMessage(getMsg(), (p) => callback(p.data || {})) : null));
}
