// Live location: one shared watchPosition, paused while the app is in the background.
let watchId = null;
let wanted = false;
let last = null; // { lat, lng, accuracy, at }
const listeners = new Set();

const OPTIONS = { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 };

function emit(pos) {
  last = pos;
  for (const fn of listeners) fn(pos);
}

function begin() {
  if (watchId !== null || !('geolocation' in navigator)) return;
  watchId = navigator.geolocation.watchPosition(
    (p) => emit({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() }),
    (err) => {
      if (err.code === 1) stopTracking(); // permission denied: stop asking
    },
    OPTIONS,
  );
}

function pause() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
  else if (wanted) begin();
});

/** Start live tracking (asks for permission the first time). */
export function startTracking() {
  wanted = true;
  if (!document.hidden) begin();
}

export function stopTracking() {
  wanted = false;
  pause();
}

export function isTracking() {
  return wanted;
}

export function onPosition(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Latest fix if it's recent enough, else null. */
export function lastPosition(maxAgeMs = 30000) {
  return last && Date.now() - last.at < maxAgeMs ? last : null;
}

/** One-shot position (uses a fresh tracked fix when available). */
export function getPosition() {
  // watchPosition only fires when you move, so while it's running its last fix IS
  // your current position even if it's minutes old (you've been standing still).
  const recent = lastPosition(watchId !== null ? 5 * 60000 : 15000);
  if (recent) return Promise.resolve(recent);
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(Object.assign(new Error('Location is not available in this browser.'), { code: 'unsupported' }));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() };
        emit(pos);
        resolve(pos);
      },
      (err) => {
        if (err.code === 1) return reject(Object.assign(new Error('Location is turned off for this app.'), { code: 'denied' }));
        const stale = lastPosition(10 * 60000); // better than nothing if a fresh fix times out
        if (stale) resolve(stale);
        else reject(new Error('Could not get your location.'));
      },
      { ...OPTIONS, timeout: 10000 },
    );
  });
}

/** True if the user already allowed location for this site (so we can track without prompting). */
export async function locationAllowed() {
  try {
    const status = await navigator.permissions?.query({ name: 'geolocation' });
    return status?.state === 'granted';
  } catch {
    return false;
  }
}

export function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
