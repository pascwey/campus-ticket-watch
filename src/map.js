import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CAMPUS, AREA_BOUNDS } from './config.js';

let map;
let draftMarker = null;
let meMarker = null;
let alertCircle = null;
let lastPopupClose = 0;

export function createMap(container) {
  map = L.map(container, {
    center: [CAMPUS.lat, CAMPUS.lng],
    zoom: CAMPUS.zoom,
    minZoom: 12,
    maxZoom: 19,
    zoomControl: true,
    maxBounds: [
      [AREA_BOUNDS.minLat, AREA_BOUNDS.minLng],
      [AREA_BOUNDS.maxLat, AREA_BOUNDS.maxLng],
    ],
    maxBoundsViscosity: 0.8,
  });

  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(map);

  L.circleMarker([CAMPUS.lat, CAMPUS.lng], {
    radius: 7, color: '#c2410c', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false,
  }).addTo(map).bindTooltip(CAMPUS.name, { permanent: true, direction: 'top', offset: [0, -8] });

  // A tap that only closes an open popup shouldn't also start a report.
  map.on('popupclose', () => (lastPopupClose = Date.now()));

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
  map.on('click', (e) => {
    if (Date.now() - lastPopupClose < 300) return;
    callback(e.latlng);
  });
}

export function pinIcon({ color, emoji, extraClass = '' }) {
  const html = `<div class="pin ${extraClass}" style="--c:${color}"><span>${emoji}</span></div>`;
  return L.divIcon({ html, className: '', iconSize: [36, 36], iconAnchor: [3, 36], popupAnchor: [15, -34] });
}

// ---- Report markers, keyed by report id ----
const reportMarkers = new Map(); // id -> { marker, iconKey }

/** Add or update a marker. `buildPopup` is called each time the popup opens/refreshes. */
export function upsertReportMarker(id, { lat, lng }, iconOpts, buildPopup) {
  const iconKey = JSON.stringify(iconOpts);
  let entry = reportMarkers.get(id);
  if (!entry) {
    const marker = L.marker([lat, lng], { icon: pinIcon(iconOpts), riseOnHover: true })
      .bindPopup(buildPopup, { maxWidth: 280, autoPanPadding: [16, 70] })
      .addTo(map);
    entry = { marker, iconKey, buildPopup };
    reportMarkers.set(id, entry);
    return entry.marker;
  }
  if (entry.iconKey !== iconKey) {
    entry.marker.setIcon(pinIcon(iconOpts));
    entry.iconKey = iconKey;
  }
  entry.marker.setLatLng([lat, lng]);
  entry.buildPopup = buildPopup;
  entry.marker.getPopup().setContent(buildPopup); // re-renders if open
  return entry.marker;
}

export function removeReportMarker(id) {
  const entry = reportMarkers.get(id);
  if (entry) entry.marker.remove();
  reportMarkers.delete(id);
}

export function reportMarkerIds() {
  return [...reportMarkers.keys()];
}

export function openReportPopup(id) {
  const entry = reportMarkers.get(id);
  if (!entry) return false;
  map.flyTo(entry.marker.getLatLng(), Math.max(map.getZoom(), 17), { duration: 0.6 });
  setTimeout(() => entry.marker.openPopup(), 650);
  return true;
}

export function refreshOpenPopup(id) {
  const entry = reportMarkers.get(id);
  if (entry?.marker.isPopupOpen()) entry.marker.getPopup().setContent(entry.buildPopup);
}

export function setDraftPin(latlng) {
  clearDraftPin();
  draftMarker = L.marker(latlng, {
    icon: L.divIcon({
      html: '<div class="pin" style="--c:#64748b"><span>📍</span></div>',
      className: 'draft-pin', iconSize: [36, 36], iconAnchor: [3, 36],
    }),
    interactive: false,
    keyboard: false,
  }).addTo(map);
}

export function clearDraftPin() {
  if (draftMarker) draftMarker.remove();
  draftMarker = null;
}

export function flyToCampus() {
  map.flyTo([CAMPUS.lat, CAMPUS.lng], CAMPUS.zoom, { duration: 0.6 });
}

export function showAlertCircle(lat, lng, radius) {
  if (alertCircle) alertCircle.remove();
  alertCircle = L.circle([lat, lng], {
    radius, color: '#2563eb', weight: 2, dashArray: '6 6', fillOpacity: 0.06, interactive: false,
  }).addTo(map);
}

export function hideAlertCircle() {
  if (alertCircle) alertCircle.remove();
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
  if (meMarker) meMarker.remove();
  meMarker = L.layerGroup([
    L.circle([lat, lng], { radius: Math.min(accuracy || 30, 300), color: '#2563eb', weight: 1, fillOpacity: 0.1, interactive: false }),
    L.circleMarker([lat, lng], { radius: 7, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false }),
  ]).addTo(map);
  map.flyTo([lat, lng], Math.max(map.getZoom(), 16), { duration: 0.6 });
}
