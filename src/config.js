// App-wide constants. Keep the numbers here in sync with firestore.rules and
// push-server/lib/shared.js — the rules are what actually enforce them.

export const CAMPUS = {
  name: 'RIT Kosovo',
  lat: 42.6703704173548,
  lng: 21.19228210388628,
  zoom: 16,
};

// Reports must be within ~3 km of campus (also enforced in firestore.rules).
export const AREA_BOUNDS = { minLat: 42.645, maxLat: 42.695, minLng: 21.157, maxLng: 21.227 };

export const REPORT_TTL_MS = 2 * 60 * 60 * 1000; // reports expire after 2 hours
export const COOLDOWN_MS = 5 * 60 * 1000;        // 1 report per user per 5 minutes
export const FRESH_MS = 15 * 60 * 1000;          // pins pulse while this new
export const NOTE_MAX = 80;

export const REPORT_TYPES = {
  enforcement: { label: 'Enforcement here now', status: 'Enforcement reported', color: '#d92d20' },
  tickets: { label: 'Tickets on cars', status: 'Tickets on cars', color: '#e08a00' },
  clear: { label: 'Looks clear', status: 'Reported clear', color: '#12a150' },
};

export const RADIUS_OPTIONS_M = [250, 500, 1000, 2000];
export const DEFAULT_RADIUS_M = 500;
