import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CAMPUS, AREA_BOUNDS } from './config.js';

let map;
let draftMarker = null;
let meMarker = null;
let alertCircle = null;
const reportMarkers = new Map(); // id -> { marker, key }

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

  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    className: 'base-tiles', // desaturated in CSS so report colours stand out
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(map);

  L.marker([CAMPUS.lat, CAMPUS.lng], {
    icon: L.divIcon({
      className: '',
      html: `<div class="campus-label"><b></b><span>${CAMPUS.name}</span></div>`,
      iconSize: [120, 16],
      iconAnchor: [5, 8],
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

function dotIcon({ color, classes = '' }) {
  return L.divIcon({
    className: '',
    html: `<div class="marker ${classes}" style="--c:${color}"><i></i></div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });
}

// ---- Report markers, keyed by report id ----
export function upsertReportMarker(id, { lat, lng }, iconOpts, onSelect) {
  const key = JSON.stringify(iconOpts);
  const entry = reportMarkers.get(id);
  if (!entry) {
    const marker = L.marker([lat, lng], { icon: dotIcon(iconOpts), keyboard: true, title: iconOpts.title || '' })
      .on('click', () => onSelect(id))
      .addTo(map);
    reportMarkers.set(id, { marker, key });
    return;
  }
  if (entry.key !== key) {
    entry.marker.setIcon(dotIcon(iconOpts));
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

export function flyTo({ lat, lng }, minZoom = 17) {
  map.flyTo([lat, lng], Math.max(map.getZoom(), minZoom), { duration: 0.5 });
}

export function setDraftPin(latlng) {
  clearDraftPin();
  draftMarker = L.marker(latlng, {
    icon: dotIcon({ color: 'var(--ink)', classes: 'draft fresh' }),
    interactive: false,
    keyboard: false,
  }).addTo(map);
}

export function clearDraftPin() {
  draftMarker?.remove();
  draftMarker = null;
}

export function flyToCampus() {
  map.flyTo([CAMPUS.lat, CAMPUS.lng], CAMPUS.zoom, { duration: 0.5 });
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

/** Ask the browser for the user's position (one-shot). */
export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Location is not available in this browser.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (err) => reject(new Error(err.code === 1 ? 'Location permission was denied.' : 'Could not get your location.')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  });
}

export function showMe({ lat, lng, accuracy }) {
  meMarker?.remove();
  meMarker = L.layerGroup([
    L.circle([lat, lng], { radius: Math.min(accuracy || 30, 300), stroke: false, fillColor: '#3b82f6', fillOpacity: 0.12, interactive: false }),
    L.circleMarker([lat, lng], { radius: 6, color: '#fff', weight: 2.5, fillColor: '#3b82f6', fillOpacity: 1, interactive: false }),
  ]).addTo(map);
  flyTo({ lat, lng }, 16);
}
