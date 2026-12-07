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

// Installed Android apps use a redirect (same storage as the app, authDomain is the
// app's own domain). Installed iPhone apps must NOT redirect: iOS opens Google's page
// in a separate in-app browser with its own storage, so the login never reaches the
// app. A popup keeps a link back to the app, so iPhone tries that first.
const useRedirect = isStandalone && !isIOS;

export async function signIn() {
  if (useRedirect) return signInWithRedirect(auth, provider);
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

/** Emulator-only: current ID token (lets tests delete the account server-side). */
export function devIdToken() {
  if (import.meta.env.VITE_USE_EMULATORS !== 'true') throw new Error('devIdToken is emulator-only');
  return auth.currentUser?.getIdToken();
}

const DEAD_SESSION_CODES = new Set([
  'auth/invalid-refresh-token', 'auth/user-token-expired', 'auth/user-not-found',
  'auth/user-disabled', 'auth/invalid-user-token', 'auth/user-deleted',
]);

/**
 * Checks the current login can still be renewed. Returns false (after signing out)
 * when it can't, e.g. the account was deleted or the local test server was reset.
 * Network errors count as "still valid": the app keeps working offline.
 */
export async function ensureSession() {
  const user = auth.currentUser;
  if (!user) return false;
  try {
    await user.getIdToken(true);
    return true;
  } catch (err) {
    if (!DEAD_SESSION_CODES.has(err.code)) return true;
    console.warn('Session expired:', err.code);
    await fbSignOut(auth);
    return false;
  }
}

export function signOut() {
  return fbSignOut(auth);
}

export function watchAuth(callback) {
  getRedirectResult(auth).catch((err) => {
    console.warn('Redirect sign-in failed:', err.code);
    const box = document.querySelector('#signin-error');
    if (box) {
      box.textContent = `Sign-in didn't complete (${(err.code || 'unknown').replace('auth/', '')}). Please try again.`;
      box.hidden = false;
    }
  });
  return onAuthStateChanged(auth, callback);
}
