import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut as fbSignOut,
} from 'firebase/auth';
import { auth } from './firebase.js';
import { isIOS, isStandalone } from './pwa.js';

const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

// Installed iOS web apps can't open popups reliably, so they use a redirect.
const isStandaloneIOS = isIOS && isStandalone;

export async function signIn() {
  if (isStandaloneIOS) return signInWithRedirect(auth, provider);
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment') {
      return signInWithRedirect(auth, provider);
    }
    if (err.code === 'auth/popup-closed-by-user' || err.code === 'auth/cancelled-popup-request') return;
    throw err;
  }
}

/** Emulator-only: sign in as a fake Google user without a popup (used by tests). */
export async function devSignIn(sub) {
  if (import.meta.env.VITE_USE_EMULATORS !== 'true') throw new Error('devSignIn is emulator-only');
  const { signInWithCredential } = await import('firebase/auth');
  const fakeIdToken = JSON.stringify({ sub, email: `${sub}@example.com`, email_verified: true, name: sub });
  return signInWithCredential(auth, GoogleAuthProvider.credential(fakeIdToken));
}

export function signOut() {
  return fbSignOut(auth);
}

export function watchAuth(callback) {
  getRedirectResult(auth).catch((err) => console.warn('Redirect sign-in failed:', err.code));
  return onAuthStateChanged(auth, callback);
}
