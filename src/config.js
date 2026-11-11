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
export const GONE_THRESHOLD = 2;                 // "Gone" votes that clear a report early
export const NEARBY_WARN_M = 150;                // in-app warning distance

// Icons are 24×24 stroke paths (white on the coloured pin).
export const REPORT_TYPES = {
  enforcement: {
    label: 'Enforcement here now',
    short: 'Enforcement',
    status: 'Enforcement reported',
    color: '#d92d20',
    icon: '<path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6l-7-3Z"/><path d="m12 8.2 1.1 2.2 2.4.4-1.8 1.7.4 2.4-2.1-1.1-2.1 1.1.4-2.4-1.8-1.7 2.4-.4Z" fill="currentColor" stroke="none"/>',
  },
  tickets: {
    label: 'Tickets on cars',
    short: 'Tickets',
    status: 'Tickets on cars',
    color: '#e08a00',
    icon: '<path d="M4 7a2 2 0 0 0 2-2h12a2 2 0 0 0 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 0-2 2H6a2 2 0 0 0-2-2v-3a2 2 0 0 0 0-4Z"/><path d="M9.5 9.5h5M9.5 12h5M9.5 14.5h3"/>',
  },
  clear: {
    label: 'Looks clear',
    short: 'Clear',
    status: 'Reported clear',
    color: '#12a150',
    icon: '<path d="m5.5 12.5 4 4L18.5 7.5"/>',
  },
};

export function typeIcon(type, size = 20) {
  const t = REPORT_TYPES[type] || REPORT_TYPES.enforcement;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${t.icon}</svg>`;
}

export const RADIUS_OPTIONS_M = [250, 500, 1000, 2000];
export const DEFAULT_RADIUS_M = 500;
