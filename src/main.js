import './style.css';
import { isConfigured } from './firebase.js';
import * as authApi from './auth.js';
import * as reportsApi from './reports.js';
import { registerServiceWorker } from './pwa.js';
import { initAlertsPanel, alertsSignedIn, alertsSigningOut } from './alertsPanel.js';
import { CAMPUS, REPORT_TYPES, REPORT_TTL_MS, COOLDOWN_MS, FRESH_MS, NOTE_MAX } from './config.js';
import { $, toast, timeAgo, formatDuration, friendlyError } from './ui.js';
import {
  createMap, onMapTap, isInArea, setDraftPin, clearDraftPin, flyToCampus, flyTo, getPosition, showMe,
  upsertReportMarker, removeReportMarker, reportMarkerIds,
} from './map.js';

const api = { ...authApi, ...reportsApi };

let currentUser = null;
let reports = [];            // live reports, newest first
let unsubscribeReports = null;
let lastReportAt = 0;        // ms; mirrors limits/{uid}.lastReportAt
let draftLatLng = null;
let selectedId = null;
const confirmed = new Set(); // report ids this user already confirmed
let pendingDeepLink = new URLSearchParams(location.search).get('report');

// ---------------- Map ----------------
createMap($('#map'));
$('#campus-btn').addEventListener('click', flyToCampus);
$('#locate-btn').addEventListener('click', async () => {
  try {
    showMe(await getPosition());
  } catch (err) {
    toast(err.message);
  }
});

onMapTap((latlng) => {
  if (!currentUser) return;
  if (selectedId) return selectReport(null); // first tap just closes the details card
  if (!isInArea(latlng)) return toast('Reports are limited to about 3 km around campus.');
  setDraftPin(latlng);
  openReportForm(latlng);
});

registerServiceWorker();

if (!isConfigured) {
  $('#setup').hidden = false;
} else {
  start();
}

function start() {
  if (import.meta.env.VITE_USE_EMULATORS === 'true') {
    window.__ctwDevSignIn = api.devSignIn;
    window.__ctwDevSignOut = api.signOut;
  }
  wireAccount();
  wireReportForm();
  wireDetail();
  initAlertsPanel({ onAlertTap: (id) => selectReport(id, { fly: true }) });
  $('#status-main').addEventListener('click', () => reports[0] && selectReport(reports[0].id, { fly: true }));
  setInterval(render, 30 * 1000); // expire pins, refresh "x min ago"

  api.watchAuth((user) => {
    currentUser = user;
    const signedIn = Boolean(user);
    $('#signin').hidden = signedIn;
    $('#account-btn').hidden = !signedIn;
    $('#alerts-btn').hidden = !signedIn;
    $('#status').hidden = !signedIn;

    unsubscribeReports?.();
    unsubscribeReports = null;
    reports = [];
    confirmed.clear();
    selectReport(null);
    render();
    if (!user) return;

    const name = user.displayName || user.email || '';
    $('#avatar-initial').textContent = (name.trim()[0] || '?').toUpperCase();
    $('#account-name').textContent = [user.displayName, user.email].filter(Boolean).join(' · ');

    unsubscribeReports = api.watchReports(
      (list) => {
        reports = list;
        render();
        if (pendingDeepLink && reports.some((r) => r.id === pendingDeepLink)) {
          selectReport(pendingDeepLink, { fly: true });
          pendingDeepLink = null;
          history.replaceState(null, '', location.pathname);
        }
      },
      (err) => {
        console.error('Reports listener failed:', err);
        toast(friendlyError(err));
      },
    );
    api.getLastReportAt(user.uid).then((t) => (lastReportAt = t)).catch(() => {});
    alertsSignedIn(user);
  });
}

// ---------------- Account ----------------
function wireAccount() {
  $('#signin-btn').addEventListener('click', async () => {
    $('#signin-error').hidden = true;
    try {
      await api.signIn();
    } catch (err) {
      console.error(err);
      $('#signin-error').textContent = friendlyError(err);
      $('#signin-error').hidden = false;
    }
  });
  $('#account-btn').addEventListener('click', () => $('#account-sheet').showModal());
  $('#account-close').addEventListener('click', () => $('#account-sheet').close());
  $('#signout-btn').addEventListener('click', async () => {
    $('#account-sheet').close();
    await alertsSigningOut();
    await api.signOut();
    toast('Signed out');
  });
  closeOnBackdrop($('#account-sheet'));
}

function closeOnBackdrop(dialog) {
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
}

// ---------------- Report form ----------------
let cooldownTimer = null;

function wireReportForm() {
  const sheet = $('#report-sheet');
  const form = $('#report-form');
  const note = $('#note');

  note.addEventListener('input', () => ($('#note-count').textContent = `${note.value.length}/${NOTE_MAX}`));
  form.addEventListener('change', updateSubmitState);
  $('#report-cancel').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', () => {
    clearDraftPin();
    clearInterval(cooldownTimer);
  });
  closeOnBackdrop(sheet);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = form.elements.type.value;
    if (!type) return;
    const errorEl = $('#report-error');
    errorEl.hidden = true;
    const submit = $('#report-submit');
    submit.disabled = true;
    submit.textContent = 'Posting…';
    try {
      await api.createReport({ type, note: note.value.slice(0, NOTE_MAX), ...draftLatLng });
      lastReportAt = Date.now();
      sheet.close();
      toast('Posted. Students nearby will be alerted.');
    } catch (err) {
      console.error('createReport failed:', err);
      errorEl.textContent = friendlyError(err);
      errorEl.hidden = false;
      if (err.code === 'permission-denied') api.getLastReportAt(currentUser.uid).then((t) => (lastReportAt = t));
    } finally {
      submit.textContent = 'Post report';
      updateSubmitState();
    }
  });
}

function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function openReportForm(latlng) {
  draftLatLng = { lat: latlng.lat, lng: latlng.lng };
  $('#report-form').reset();
  $('#note-count').textContent = `0/${NOTE_MAX}`;
  $('#report-error').hidden = true;
  const d = distanceM(draftLatLng, CAMPUS);
  $('#report-where').textContent = d < 150 ? 'On campus' : `${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d / 10) * 10 + ' m'} from campus`;
  $('#report-sheet').showModal();
  updateSubmitState();
  clearInterval(cooldownTimer);
  cooldownTimer = setInterval(updateSubmitState, 1000);
}

function updateSubmitState() {
  const left = lastReportAt + COOLDOWN_MS - Date.now();
  const waiting = left > 0;
  const hasType = Boolean($('#report-form').elements.type.value);
  $('#report-submit').disabled = waiting || !hasType;
  $('#cooldown').hidden = !waiting;
  if (waiting) {
    const s = Math.ceil(left / 1000);
    $('#cooldown').textContent = `You can post again in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
}

// ---------------- Status + markers ----------------
function liveReports() {
  const now = Date.now();
  return reports.filter((r) => !api.isExpired(r, now));
}

function render() {
  const now = Date.now();
  const live = liveReports();
  const liveIds = new Set(live.map((r) => r.id));
  for (const id of reportMarkerIds()) if (!liveIds.has(id)) removeReportMarker(id);

  for (const r of [...live].reverse()) { // oldest first so newest draw on top
    const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
    const age = now - r.createdAt;
    const classes = [age < FRESH_MS && 'fresh', age > 60 * 60 * 1000 && 'old', r.id === selectedId && 'selected']
      .filter(Boolean).join(' ');
    upsertReportMarker(r.id, r, { color: t.color, classes, title: t.label }, (id) => selectReport(id));
  }

  renderStatus(live);
  if (selectedId) {
    if (liveIds.has(selectedId)) renderDetail();
    else selectReport(null);
  }
}

function renderStatus(live) {
  const latest = live[0];
  const dot = $('#status-dot');
  $('#status-chevron').toggleAttribute('hidden', !latest); // SVG has no .hidden property
  $('#status-main').disabled = !latest;
  if (!latest) {
    dot.className = 'dot neutral';
    $('#status-title').textContent = 'No reports in the last 2 hours';
    $('#status-sub').textContent = 'Tap the map to report what you see';
    return;
  }
  const t = REPORT_TYPES[latest.type] || REPORT_TYPES.enforcement;
  dot.className = 'dot';
  dot.style.setProperty('--c', t.color);
  $('#status-title').textContent = `${t.status} · ${timeAgo(latest.createdAt)}`;
  $('#status-sub').textContent =
    live.length === 1 ? '1 active report · tap the map to add one' : `${live.length} active reports · tap the map to add one`;
}

// ---------------- Details card ----------------
let deleteArmedTimer = null;

function wireDetail() {
  $('#detail-close').addEventListener('click', () => selectReport(null));
  document.addEventListener('keydown', (e) => e.key === 'Escape' && selectedId && selectReport(null));

  $('#detail-confirm').addEventListener('click', async () => {
    const id = selectedId;
    const btn = $('#detail-confirm');
    btn.disabled = true;
    try {
      await api.confirmReport(id);
      confirmed.add(id);
      toast('Thanks for confirming');
    } catch (err) {
      console.error('confirm failed:', err);
      if (err.code === 'permission-denied') confirmed.add(id); // almost always "already confirmed"
      toast(err.code === 'permission-denied' ? 'You already confirmed this one' : friendlyError(err));
    }
    renderDetail();
  });

  $('#detail-delete').addEventListener('click', async () => {
    const btn = $('#detail-delete');
    if (!btn.classList.contains('armed')) {
      btn.classList.add('armed');
      btn.textContent = 'Tap again to delete';
      clearTimeout(deleteArmedTimer);
      deleteArmedTimer = setTimeout(disarmDelete, 3000);
      return;
    }
    disarmDelete();
    btn.disabled = true;
    try {
      await api.deleteReport(selectedId);
      selectReport(null);
      toast('Report deleted');
    } catch (err) {
      btn.disabled = false;
      toast(friendlyError(err));
    }
  });
}

function disarmDelete() {
  clearTimeout(deleteArmedTimer);
  const btn = $('#detail-delete');
  btn.classList.remove('armed');
  btn.textContent = 'Delete';
}

function selectReport(id, { fly = false } = {}) {
  const prev = selectedId;
  selectedId = id && reports.some((r) => r.id === id) ? id : null;
  $('#detail').hidden = !selectedId;
  $('#status').hidden = Boolean(selectedId) || !currentUser;
  disarmDelete();
  if (selectedId) {
    const r = reports.find((x) => x.id === selectedId);
    if (fly) flyTo(r);
    renderDetail();
    if (!confirmed.has(selectedId) && r.uid !== currentUser?.uid) {
      api.hasConfirmed(selectedId).then((yes) => {
        if (yes) { confirmed.add(r.id); if (selectedId === r.id) renderDetail(); }
      }).catch(() => {});
    }
  }
  if (prev !== selectedId) render();
}

function renderDetail() {
  const r = reports.find((x) => x.id === selectedId);
  if (!r) return;
  const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
  const mine = r.uid === currentUser?.uid;
  const expiresIn = REPORT_TTL_MS - (Date.now() - r.createdAt);

  $('#detail-dot').style.setProperty('--c', t.color);
  $('#detail-title').textContent = t.label;
  $('#detail-note').textContent = r.note ? `“${r.note}”` : '';

  const meta = [timeAgo(r.createdAt)];
  if (r.confirmCount) meta.push(`${r.confirmCount} confirmed${r.lastConfirmedAt ? ` (last ${timeAgo(r.lastConfirmedAt)})` : ''}`);
  meta.push(`expires in ${formatDuration(expiresIn)}`);
  if (mine) meta.unshift('Your report');
  $('#detail-meta').textContent = meta.join(' · ');

  const confirmBtn = $('#detail-confirm');
  confirmBtn.hidden = mine;
  const done = confirmed.has(r.id);
  confirmBtn.disabled = done || r.pending;
  confirmBtn.textContent = done ? 'Confirmed' : 'Still here';
  $('#detail-delete').hidden = !mine;
}
