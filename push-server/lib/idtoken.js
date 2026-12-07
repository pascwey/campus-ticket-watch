// Verifies Firebase ID tokens with `jose`, following Google's documented method for
// third-party JWT libraries: RS256 signature against Google's published keys, issuer
// https://securetoken.google.com/<project>, audience <project>, not expired, and a uid.
// (firebase-admin/auth isn't used: its jwks-rsa dependency crashes on Vercel's runtime.)
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { projectId } from './firebase.js';

const GOOGLE_KEYS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
);

export const idTokens = {
  /** Resolves to { uid } for a valid token, throws otherwise. Tests may replace this. */
  async verify(token) {
    const { payload } = await jwtVerify(token, GOOGLE_KEYS, {
      algorithms: ['RS256'],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    });
    if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('token has no uid');
    if (typeof payload.auth_time === 'number' && payload.auth_time * 1000 > Date.now() + 60_000) {
      throw new Error('auth_time is in the future');
    }
    return { uid: payload.sub };
  },
};
