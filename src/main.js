import './style.css';
import { isConfigured } from './firebase.js';
import * as authApi from './auth.js';
import * as reportsApi from './reports.js';
import { registerServiceWorker } from './pwa.js';
import { initAlertsPanel, alertsSignedIn, alertsSigningOut } from './alertsPanel.js';
import { REPORT_TYPES, REPORT_TTL_MS, COOLDOWN_MS, NOTE_MAX } from './config.js';
import { $, el, toast, timeAgo, formatDuration, friendlyError } from './ui.js';
import {
  createMap, onMapTap, isInArea, setDraftPin, clearDraftPin, flyToCampus, getPosition, showMe,
  upsertReportMarker, removeReportMarker, reportMarkerIds, openReportPopup, refreshOpenPopup,
} from './map.js';

let currentUser = null;
const api = { ...authApi, ...reportsApi };
let reports = [];
let unsubscribeReports = null;
let lastReportAt = 0;      // ms; mirrors limits/{uid}.lastReportAt
let draftLatLng = null;
const confirmed = new Set(); // report ids this user already confirmed
const deepLinkId = new URLSearchParams(location.search).get('report');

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
  if (!isInArea(latlng)) {
    toast('That spot is too far from campus.');
    return;
  }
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
  initAlertsPanel({ onAlertTap: (id) => setTimeout(() => openReportPopup(id), 800) });
  setInterval(renderReports, 60 * 1000); // drop expired pins, refresh "x min ago"

  api.watchAuth(async (user) => {
    currentUser = user;
    const signedIn = Boolean(user);
    $('#signin').hidden = signedIn;
    $('#account-btn').hidden = !signedIn;
    $('#alerts-btn').hidden = !signedIn;
    $('#hint').hidden = !signedIn;

    if (unsubscribeReports) unsubscribeReports();
    unsubscribeReports = null;
    reports = [];
    confirmed.clear();
    renderReports();
    if (!user) return;

    $('#avatar').src = user.photoURL || '/icons/icon-192.png';
    $('#account-name').textContent = user.displayName || user.email || 'you';

    unsubscribeReports = api.watchReports(
      (list) => {
        reports = list;
        renderReports();
        if (deepLinkId && openReportPopup(deepLinkId)) history.replaceState(null, '', location.pathname);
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

  note.addEventListener('input', () => ($('#note-count').textContent = note.value.length));
  $('#report-cancel').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', () => {
    clearDraftPin();
    clearInterval(cooldownTimer);
  });
  closeOnBackdrop(sheet);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = form.elements.type.value;
    const errorEl = $('#report-error');
    errorEl.hidden = true;
    if (!type) {
      errorEl.textContent = 'Pick what you saw.';
      errorEl.hidden = false;
      return;
    }
    const submit = $('#report-submit');
    submit.disabled = true;
    submit.textContent = 'Posting…';
    try {
      await api.createReport({ type, note: note.value.slice(0, NOTE_MAX), ...draftLatLng });
      lastReportAt = Date.now();
      sheet.close();
      toast('Report posted. Students nearby will get an alert.');
    } catch (err) {
      console.error('createReport failed:', err);
      errorEl.textContent = friendlyError(err);
      errorEl.hidden = false;
      if (err.code === 'permission-denied') api.getLastReportAt(currentUser.uid).then((t) => (lastReportAt = t));
    } finally {
      submit.textContent = 'Post report';
      updateCooldown();
    }
  });
}

function openReportForm(latlng) {
  draftLatLng = { lat: latlng.lat, lng: latlng.lng };
  const form = $('#report-form');
  form.reset();
  $('#note-count').textContent = '0';
  $('#report-error').hidden = true;
  $('#report-sheet').showModal();
  updateCooldown();
  clearInterval(cooldownTimer);
  cooldownTimer = setInterval(updateCooldown, 1000);
}

function updateCooldown() {
  const left = lastReportAt + COOLDOWN_MS - Date.now();
  const waiting = left > 0;
  $('#report-submit').disabled = waiting;
  $('#cooldown').hidden = !waiting;
  if (waiting) {
    const s = Math.ceil(left / 1000);
    $('#cooldown').textContent = `You can post again in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (1 report every 5 minutes).`;
  } else {
    clearInterval(cooldownTimer);
  }
}

// ---------------- Rendering reports ----------------
function renderReports() {
  const now = Date.now();
  const live = reports.filter((r) => !api.isExpired(r, now));
  const liveIds = new Set(live.map((r) => r.id));
  for (const id of reportMarkerIds()) if (!liveIds.has(id)) removeReportMarker(id);

  // Oldest first so the newest pins are drawn on top.
  for (const r of [...live].reverse()) {
    const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
    const classes = [];
    if (r.uid === currentUser?.uid) classes.push('mine');
    if (now - r.createdAt > 60 * 60 * 1000) classes.push('old');
    upsertReportMarker(
      r.id,
      r,
      { color: t.color, emoji: t.emoji, extraClass: classes.join(' ') },
      () => buildPopup(r),
    );
  }
}

function buildPopup(r) {
  const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
  const mine = r.uid === currentUser?.uid;
  const expiresIn = REPORT_TTL_MS - (Date.now() - r.createdAt);

  const meta = [`${timeAgo(r.createdAt)}`, `expires in ${formatDuration(expiresIn)}`];
  const confirmLine = r.confirmCount
    ? `👍 ${r.confirmCount} ${r.confirmCount === 1 ? 'person says' : 'people say'} still here` +
      (r.lastConfirmedAt ? ` · last ${timeAgo(r.lastConfirmedAt)}` : '')
    : null;

  const buttons = el('div', { class: 'row' });
  if (mine) {
    buttons.append(
      el('button', {
        class: 'btn small danger', type: 'button',
        onclick: async (e) => {
          if (!confirm('Delete your report?')) return;
          e.currentTarget.disabled = true;
          try {
            await api.deleteReport(r.id);
            toast('Report deleted');
          } catch (err) {
            toast(friendlyError(err));
          }
        },
      }, 'Delete'),
    );
  } else {
    const already = confirmed.has(r.id);
    const btn = el('button', {
      class: 'btn small primary', type: 'button', disabled: already || r.pending,
      onclick: async () => {
        btn.disabled = true;
        try {
          await api.confirmReport(r.id);
          confirmed.add(r.id);
          toast('Thanks for confirming!');
        } catch (err) {
          console.error('confirm failed:', err);
          // permission-denied here almost always means "already confirmed"
          if (err.code === 'permission-denied') confirmed.add(r.id);
          toast(err.code === 'permission-denied' ? 'You already confirmed this one.' : friendlyError(err));
          refreshOpenPopup(r.id);
        }
      },
    }, already ? '✓ Confirmed' : '👍 Still here');
    buttons.append(btn);
    if (!already) {
      api.hasConfirmed(r.id).then((yes) => {
        if (yes) {
          confirmed.add(r.id);
          btn.disabled = true;
          btn.textContent = '✓ Confirmed';
        }
      }).catch(() => {});
    }
  }

  return el('div', { class: 'popup' },
    el('h3', {}, `${t.emoji} ${t.label}`),
    r.note ? el('p', { class: 'note' }, `“${r.note}”`) : null,
    el('p', { class: 'meta' }, meta.join(' · '), confirmLine ? el('br') : null, confirmLine),
    mine ? el('p', { class: 'meta' }, 'Your report') : null,
    buttons,
  );
}
