// App-wide constants. Keep the numbers here in sync with firestore.rules and
// push-server/lib/constants.js — the rules are what actually enforce them.

export const CAMPUS = {
  name: 'RIT Kosovo',
  lat: 42.6703704173548,
  lng: 21.19228210388628,
  zoom: 16,
};

// Reports outside this box are rejected (also enforced in firestore.rules).
export const AREA_BOUNDS = { minLat: 42.55, maxLat: 42.8, minLng: 21.05, maxLng: 21.35 };

export const REPORT_TTL_MS = 2 * 60 * 60 * 1000; // reports expire after 2 hours
export const COOLDOWN_MS = 5 * 60 * 1000;        // 1 report per user per 5 minutes
export const NOTE_MAX = 80;

export const REPORT_TYPES = {
  enforcement: { label: 'Enforcement here now', emoji: '🚨', color: '#dc2626' },
  tickets: { label: 'Tickets on cars', emoji: '🎫', color: '#d97706' },
  clear: { label: 'Looks clear', emoji: '✅', color: '#16a34a' },
};

export const RADIUS_OPTIONS_M = [250, 500, 1000, 2000];
export const DEFAULT_RADIUS_M = 500;
