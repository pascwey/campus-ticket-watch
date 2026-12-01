import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CAMPUS, AREA_BOUNDS, typeIcon } from './config.js';
import { addBaseMap } from './basemap.js';

let map;
let draftMarker = null;
let meMarker = null;
let alertCircle = null;
const reportMarkers = new Map(); // id -> { marker, key }
let viewOffsetY = 0; // px: shift so targets sit in the middle of the *visible* map (between top row and panel)

const CAP_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9.5 12 5l10 4.5L12 14 2 9.5Z"/><path d="M6 11.6V16c0 1.3 2.7 3 6 3s6-1.7 6-3v-4.4"/><path d="M22 9.5V15"/></svg>';

export function createMap(container) {
  const pad = 0.01; // let the edge of the reporting area scroll into view
  map = L.map(container, {
    center: [CAMPUS.lat, CAMPUS.lng],
    zoom: CAMPUS.zoom,
    minZoom: 14,
    maxZoom: 19,
    zoomControl: false, // pinch / scroll / double-tap / +- keys still work
    maxBounds: [
      [AREA_BOUNDS.minLat - pad, AREA_BOUNDS.minLng - pad],
      [AREA_BOUNDS.maxLat + pad, AREA_BOUNDS.maxLng + pad],
    ],
    maxBoundsViscosity: 0.9,
  });
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');

  addBaseMap(map); // vector map, falls back to OSM raster tiles

  L.marker([CAMPUS.lat, CAMPUS.lng], {
    icon: L.divIcon({
      className: '',
      html: `<div class="campus-mark"><span class="cm-badge">${CAP_ICON}</span><span class="cm-label">${CAMPUS.name}</span></div>`,
      iconSize: [120, 76],
      iconAnchor: [60, 26], // badge centre sits on campus
    }),
    interactive: false,
    keyboard: false,
    zIndexOffset: -1000,
  }).addTo(map);

  return map;
}

export function getMap() {
  return map;
}

export function isInArea({ lat, lng }) {
  return (
    lat > AREA_BOUNDS.minLat && lat < AREA_BOUNDS.maxLat &&
    lng > AREA_BOUNDS.minLng && lng < AREA_BOUNDS.maxLng
  );
}

export function onMapTap(callback) {
  map.on('click', (e) => callback(e.latlng));
}

/** Waze-style pin: coloured bubble with a type icon, plus an age badge ("12m"). */
function pinIcon({ type, color, age = '', classes = '' }) {
  const badge = age ? `<span class="pin-age">${age}</span>` : '';
  return L.divIcon({
    className: '',
    html: `<div class="pin ${classes}" style="--c:${color}"><div class="pin-head">${typeIcon(type, 18)}</div>${badge}</div>`,
    iconSize: [40, 48],
    iconAnchor: [20, 46], // tip of the pin
  });
}

// ---- Report markers, keyed by report id ----
export function upsertReportMarker(id, { lat, lng }, iconOpts, onSelect) {
  const key = JSON.stringify(iconOpts);
  const entry = reportMarkers.get(id);
  if (!entry) {
    const marker = L.marker([lat, lng], { icon: pinIcon(iconOpts), keyboard: true, title: iconOpts.title || '', riseOnHover: true })
      .on('click', () => onSelect(id))
      .addTo(map);
    reportMarkers.set(id, { marker, key });
    return;
  }
  if (entry.key !== key) {
    entry.marker.setIcon(pinIcon(iconOpts));
    entry.key = key;
  }
  entry.marker.setLatLng([lat, lng]);
}

export function removeReportMarker(id) {
  reportMarkers.get(id)?.marker.remove();
  reportMarkers.delete(id);
}

export function reportMarkerIds() {
  return [...reportMarkers.keys()];
}

/** Visible-centre offset in px (positive = the panel at the bottom is taller than the top row). */
export function setViewOffset(px) {
  viewOffsetY = Math.round(px);
}

function shifted(latlng, zoom) {
  return map.unproject(map.project(L.latLng(latlng), zoom).add([0, viewOffsetY]), zoom);
}

export function flyTo({ lat, lng }, minZoom = 17) {
  const z = Math.max(map.getZoom(), minZoom);
  map.flyTo(shifted([lat, lng], z), z, { duration: 0.5 });
}

export function setDraftPin(latlng) {
  clearDraftPin();
  draftMarker = L.marker(latlng, {
    icon: L.divIcon({
      className: '',
      html: '<div class="pin draft"><div class="pin-head"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/></svg></div></div>',
      iconSize: [40, 48],
      iconAnchor: [20, 46],
    }),
    interactive: false,
    keyboard: false,
  }).addTo(map);
}

export function clearDraftPin() {
  draftMarker?.remove();
  draftMarker = null;
}

/** Centre RIT Kosovo in the visible part of the map. */
export function flyToCampus({ animate = true } = {}) {
  const target = shifted([CAMPUS.lat, CAMPUS.lng], CAMPUS.zoom);
  if (animate) map.flyTo(target, CAMPUS.zoom, { duration: 0.6 });
  else map.setView(target, CAMPUS.zoom, { animate: false });
}

export function showAlertCircle(lat, lng, radius) {
  alertCircle?.remove();
  alertCircle = L.circle([lat, lng], {
    radius, color: 'currentColor', className: 'alert-circle',
    weight: 1.5, dashArray: '5 6', fillOpacity: 0.04, interactive: false,
  }).addTo(map);
}

export function hideAlertCircle() {
  alertCircle?.remove();
  alertCircle = null;
}

// ---- My location (blue dot) ----
let meAccuracy = null;

/** Show or move the blue dot. Doesn't move the map. */
export function setMe({ lat, lng, accuracy }) {
  const ll = [lat, lng];
  if (!meMarker) {
    meAccuracy = L.circle(ll, { radius: 30, stroke: false, fillColor: '#2f7bf6', fillOpacity: 0.12, interactive: false }).addTo(map);
    meMarker = L.marker(ll, {
      icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
      interactive: false, keyboard: false, zIndexOffset: -500,
    }).addTo(map);
  }
  meMarker.setLatLng(ll);
  meAccuracy.setLatLng(ll).setRadius(Math.min(accuracy || 30, 300));
}

export function centerOn({ lat, lng }, minZoom = 16) {
  const z = Math.max(map.getZoom(), minZoom);
  map.flyTo(shifted([lat, lng], z), z, { duration: 0.5 });
}

/** Called when the user drags the map themselves (used to leave follow mode). */
export function onUserPan(fn) {
  map.on('dragstart', fn);
}
