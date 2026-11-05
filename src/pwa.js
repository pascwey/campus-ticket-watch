import { firebaseConfig, isConfigured } from './firebase.js';

let registrationPromise = null;

/** Registers /sw.js (offline shell + push). Safe to call more than once. */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null);
  if (!registrationPromise) {
    let url = '/sw.js';
    if (isConfigured) {
      const { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId } = firebaseConfig;
      const cfg = { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId };
      url += '?config=' + encodeURIComponent(JSON.stringify(cfg));
    }
    registrationPromise = navigator.serviceWorker
      .register(url, { scope: '/' })
      .catch((err) => {
        console.error('Service worker registration failed:', err);
        registrationPromise = null;
        return null;
      });
  }
  return registrationPromise;
}

export const isIOS =
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPadOS reports as Mac

export const isStandalone =
  matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
