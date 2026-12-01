import '@fontsource-variable/nunito';
import './style.css';
import { isConfigured } from './firebase.js';
import * as authApi from './auth.js';
import * as reportsApi from './reports.js';
import * as loc from './location.js';
import { registerServiceWorker } from './pwa.js';
import { initAlertsPanel, alertsSignedIn, alertsSigningOut } from './alertsPanel.js';
import {
  CAMPUS, REPORT_TYPES, REPORT_TTL_MS, COOLDOWN_MS, FRESH_MS, NOTE_MAX, NEARBY_WARN_M, typeIcon,
} from './config.js';
import { $, el, toast, timeAgo, formatDuration, friendlyError } from './ui.js';
import {
  createMap, onMapTap, onUserPan, isInArea, setDraftPin, clearDraftPin, flyToCampus, flyTo, centerOn, setMe,
  upsertReportMarker, removeReportMarker, reportMarkerIds, setViewOffset,
} from './map.js';

const api = { ...authApi, ...reportsApi };

let currentUser = null;
let reports = [];            // reports from the last 2 h, newest first
let unsubscribeReports = null;
let lastReportAt = 0;        // ms; mirrors limits/{uid}.lastReportAt
let draft = null;            // { lat, lng, source: 'gps' | 'map', accuracy }
let selectedId = null;
let following = false;       // keep the map centred on the blue dot
const votes = new Map();     // report id -> 'here' | 'gone' (this user's vote)
const warned = new Set();    // report ids we already showed a nearby warning for
let pendingDeepLink = new URLSearchParams(location.search).get('report');
let centeredOnce = false;
const CAMPUS_WATCH_M = 600; // the top chip summarises reports this close to campus

// ---------------- Map + location ----------------
createMap($('#map'));
for (const el of document.querySelectorAll('.tile-icon')) el.innerHTML = typeIcon(el.dataset.type, 26);

const goCampus = () => {
  following = false;
  flyToCampus();
};
$('#campus-btn').addEventListener('click', goCampus);
$('#campus-chip').addEventListener('click', goCampus);

// Keep the floating buttons above the bottom panel, and treat the middle of the
// *visible* map (between the top row and the panel) as "the centre".
function syncPanel() {
  const open = [$('#detail'), $('#status')].find((p) => !p.hidden);
  const h = open ? open.offsetHeight : 0;
  const wide = matchMedia('(min-width: 760px)').matches;
  document.documentElement.style.setProperty('--panel-h', `${wide ? 0 : h}px`);
  const topH = $('.top').getBoundingClientRect().bottom;
  setViewOffset(wide ? 0 : (h - topH) / 2);
}
const panelObserver = new ResizeObserver(syncPanel);
panelObserver.observe($('#status'));
panelObserver.observe($('#detail'));
addEventListener('resize', syncPanel);
$('#locate-btn').addEventListener('click', async () => {
  try {
    const p = await loc.getPosition();
    loc.startTracking();
    following = true;
    setMe(p);
    centerOn(p);
  } catch (err) {
    toast(err.message);
  }
});
onUserPan(() => (following = false));

loc.onPosition((p) => {
  setMe(p);
  if (following) centerOn(p, 0);
  checkNearby();
});

onMapTap((latlng) => {
  if (!currentUser) return;
  if (selectedId) return selectReport(null); // first tap just closes the details card
  hideHint();
  if (!isInArea(latlng)) return toast('Reports are limited to about 3 km around campus.');
  setDraftPin(latlng);
  openReportForm({ lat: latlng.lat, lng: latlng.lng, source: 'map' });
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
    window.__ctwDevIdToken = api.devIdToken;
    window.__ctwDevDeleteMyReports = api.devDeleteMyReports;
  }
  wireAccount();
  wireReportForm();
  wireDetail();
  wireNearby();
  initAlertsPanel({ onAlertTap: (id) => selectReport(id, { fly: true }) });
  $('#report-btn').addEventListener('click', reportHere);
  $('#status-main').addEventListener('click', () => {
    const latest = liveReports()[0];
    if (latest) selectReport(latest.id, { fly: true });
  });
  setInterval(render, 30 * 1000); // expire pins, refresh ages

  api.watchAuth(async (user) => {
    currentUser = user;
    const signedIn = Boolean(user);
    $('#signin').hidden = signedIn;
    $('#account-btn').hidden = !signedIn;
    $('#alerts-btn').hidden = !signedIn;
    $('#report-btn').hidden = !signedIn;
    $('#status').hidden = !signedIn;
    $('#nearby').hidden = true;

    unsubscribeReports?.();
    unsubscribeReports = null;
    reports = [];
    votes.clear();
    warned.clear();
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
        checkNearby();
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
    syncPanel();
    if (!centeredOnce && !pendingDeepLink) {
      centeredOnce = true;
      flyToCampus({ animate: false }); // open on RIT Kosovo, centred in the visible map
    }
    api.getLastReportAt(user.uid).then((t) => (lastReportAt = t)).catch(() => {});
    alertsSignedIn(user);
    if (!(await checkSession())) return;
    // Show the blue dot right away if location was allowed before (no prompt).
    if (await loc.locationAllowed()) loc.startTracking();
  });
}

// ---------------- Connection helpers ----------------
const CONFIRM_WAIT_MS = 8000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolves to 'ok' when the server confirms, or 'pending' if that takes too long. */
function confirmedOrPending(promise) {
  return Promise.race([promise.then(() => 'ok'), wait(CONFIRM_WAIT_MS).then(() => 'pending')]);
}

/** Signs out with a clear message if the saved login can no longer be renewed. */
async function checkSession() {
  if (await api.ensureSession()) return true;
  $('#signin-error').textContent = 'Your session expired. Please sign in again.';
  $('#signin-error').hidden = false;
  return false;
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

// ---------------- Hint ----------------
let hintTimer = null;
function showHint(text, ms = 5000) {
  $('#hint').textContent = text;
  $('#hint').hidden = false;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(hideHint, ms);
}
function hideHint() {
  clearTimeout(hintTimer);
  $('#hint').hidden = true;
}

// ---------------- Reporting ----------------
/** Report button: place the report where you're standing. */
async function reportHere() {
  if (!currentUser) return;
  if (!(await checkSession())) return;
  if (selectedId) selectReport(null);
  const btn = $('#report-btn');
  const label = btn.querySelector('.fab-label');
  btn.disabled = true;
  label.textContent = 'Locating…';
  try {
    const p = await loc.getPosition();
    loc.startTracking();
    setMe(p);
    if (!isInArea(p)) {
      showHint("You're not near campus. Tap the map where it is.");
      return;
    }
    following = false;
    centerOn(p, 17);
    setDraftPin(p);
    openReportForm({ lat: p.lat, lng: p.lng, accuracy: p.accuracy, source: 'gps' });
  } catch (err) {
    showHint(`${err.message} Tap the map where it is.`);
  } finally {
    btn.disabled = false;
    label.textContent = 'Report';
  }
}

let cooldownTimer = null;

function wireReportForm() {
  const sheet = $('#report-sheet');
  const form = $('#report-form');
  const note = $('#note');

  note.addEventListener('input', () => ($('#note-count').textContent = `${note.value.length}/${NOTE_MAX}`));
  form.addEventListener('change', updateSubmitState);
  $('#report-cancel').addEventListener('click', () => sheet.close());
  $('#report-pick').addEventListener('click', () => {
    sheet.close();
    showHint('Tap the map where it is');
  });
  sheet.addEventListener('close', () => {
    clearDraftPin();
    clearInterval(cooldownTimer);
  });
  closeOnBackdrop(sheet);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = form.elements.type.value;
    if (!type || !draft) return;
    const errorEl = $('#report-error');
    errorEl.hidden = true;
    const submit = $('#report-submit');
    submit.disabled = true;
    submit.textContent = 'Posting…';
    try {
      const { committed } = api.createReport({ type, note: note.value.slice(0, NOTE_MAX), lat: draft.lat, lng: draft.lng });
      const outcome = await confirmedOrPending(committed);
      lastReportAt = Date.now();
      sheet.close();
      if (outcome === 'ok') {
        toast('Posted. Students nearby will be alerted.');
      } else {
        // Saved on this device; Firestore sends it when the connection is back.
        toast('Connection is slow or offline. Your report will post automatically.', 6000);
        committed
          .then(() => toast('Your report is posted. Students nearby will be alerted.'))
          .catch((err) => {
            console.error('createReport failed later:', err);
            toast(`Your report couldn't be posted: ${friendlyError(err)}`, 7000);
            api.getLastReportAt(currentUser.uid).then((t) => (lastReportAt = t)).catch(() => {});
          });
      }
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

function fmtDistance(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`;
}

function openReportForm(d) {
  draft = d;
  $('#report-form').reset();
  $('#note-count').textContent = `0/${NOTE_MAX}`;
  $('#report-error').hidden = true;
  if (d.source === 'gps') {
    $('#report-where').textContent = d.accuracy > 40 ? `At your location (±${Math.round(d.accuracy)} m).` : 'At your location.';
  } else {
    const m = loc.distanceM(d, CAMPUS);
    $('#report-where').textContent = m < 150 ? 'On campus.' : `${fmtDistance(m)} from campus.`;
  }
  $('#report-pick').hidden = d.source !== 'gps';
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
  } else {
    clearInterval(cooldownTimer);
  }
}

// ---------------- Pins + status ----------------
function liveReports() {
  const now = Date.now();
  return reports.filter((r) => api.isLive(r, now));
}

/** Compact age for the pin badge: "now", "12m", "1h", "1h 20m". */
function pinAge(createdAt) {
  const m = Math.floor((Date.now() - createdAt) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
}

function render() {
  const now = Date.now();
  const live = liveReports();
  const liveIds = new Set(live.map((r) => r.id));
  for (const id of reportMarkerIds()) if (!liveIds.has(id)) removeReportMarker(id);

  for (const r of [...live].reverse()) { // oldest first so newest draw on top
    const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
    const age = now - r.createdAt;
    const classes = [
      age < FRESH_MS && 'fresh',
      age > 60 * 60 * 1000 && age <= 90 * 60 * 1000 && 'old',
      age > 90 * 60 * 1000 && 'older',
      r.id === selectedId && 'selected',
    ].filter(Boolean).join(' ');
    upsertReportMarker(r.id, r, { type: r.type, color: t.color, age: pinAge(r.createdAt), classes, title: t.label }, (id) => selectReport(id));
  }

  renderStatus(live);
  if (selectedId) {
    if (liveIds.has(selectedId)) renderDetail();
    else selectReport(null);
  }
}

function renderStatus(live) {
  const me = loc.lastPosition(120000);
  const from = me && isInArea(me) ? me : CAMPUS;
  const latest = live[0];
  const orb = $('#status-dot');
  $('#status-chevron').toggleAttribute('hidden', !latest); // SVG has no .hidden property
  $('#status-main').disabled = !latest;

  if (!latest) {
    orb.className = 'status-orb neutral';
    orb.style.removeProperty('--c');
    $('#status-title').textContent = 'All quiet around campus';
    $('#status-sub').textContent = 'No reports in the last 2 hours · tap + to add one';
  } else {
    const t = REPORT_TYPES[latest.type] || REPORT_TYPES.enforcement;
    orb.className = 'status-orb';
    orb.style.setProperty('--c', t.color);
    $('#status-title').textContent = `${t.status} · ${timeAgo(latest.createdAt)}`;
    $('#status-sub').textContent = live.length === 1 ? '1 active report around campus' : `${live.length} active reports around campus`;
  }

  // Swipeable cards, nearest first
  const sorted = live
    .map((r) => ({ r, d: loc.distanceM(from, r) }))
    .sort((a, b) => a.d - b.d);
  $('#report-list').replaceChildren(...sorted.map(({ r, d }) => {
    const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
    const icon = el('span', { class: 'rcard-icon', 'aria-hidden': 'true' });
    icon.innerHTML = typeIcon(r.type, 20);
    const sub = [`${fmtDistance(d)} away`, pinAge(r.createdAt)];
    if (r.confirmCount) sub.push(`${r.confirmCount} still here`);
    return el('button', {
      class: 'rcard', type: 'button', role: 'listitem', style: `--c:${t.color}`,
      onclick: () => selectReport(r.id, { fly: true }),
    }, icon, el('span', { class: 'rcard-text' }, el('span', { class: 'rcard-title' }, t.short), el('span', { class: 'rcard-sub' }, sub.join(' · '))));
  }));

  // Top chip: what's happening right around RIT Kosovo
  const near = live
    .filter((r) => r.type !== 'clear')
    .map((r) => ({ r, d: loc.distanceM(CAMPUS, r) }))
    .filter((x) => x.d <= CAMPUS_WATCH_M)
    .sort((a, b) => (a.r.type === b.r.type ? a.d - b.d : a.r.type === 'enforcement' ? -1 : 1));
  if (near.length) {
    const { r, d } = near[0];
    const t = REPORT_TYPES[r.type];
    $('#chip-status').textContent = d < 150 ? `${t.short} · on campus` : `${t.short} · ${fmtDistance(d)}`;
    $('#chip-dot').style.setProperty('--c', t.color);
  } else {
    $('#chip-status').textContent = 'All clear';
    $('#chip-dot').style.setProperty('--c', 'var(--green)');
  }
  syncPanel();
}

// ---------------- Nearby warning ----------------
let nearbyTimer = null;
let nearbyId = null;

function wireNearby() {
  $('#nearby-close').addEventListener('click', hideNearby);
  $('#nearby-open').addEventListener('click', () => {
    const id = nearbyId;
    hideNearby();
    selectReport(id, { fly: true });
  });
}

function hideNearby() {
  clearTimeout(nearbyTimer);
  $('#nearby').hidden = true;
  nearbyId = null;
}

/** Warn (once per report) when you're within NEARBY_WARN_M of active enforcement or tickets. */
function checkNearby() {
  const me = loc.lastPosition(60000);
  if (!me || !currentUser) return;
  let best = null;
  for (const r of liveReports()) {
    if (r.type === 'clear' || r.uid === currentUser.uid || warned.has(r.id)) continue;
    const d = loc.distanceM(me, r);
    if (d <= NEARBY_WARN_M && (!best || d < best.d)) best = { r, d };
  }
  if (!best) return;
  const { r, d } = best;
  warned.add(r.id);
  const t = REPORT_TYPES[r.type];
  nearbyId = r.id;
  $('#nearby').style.setProperty('--c', t.color);
  $('#nearby-icon').innerHTML = typeIcon(r.type, 22);
  $('#nearby-title').textContent = d < 30 ? `${t.short} right here` : `${t.short} ${fmtDistance(d)} away`;
  $('#nearby-sub').textContent = [`Reported ${timeAgo(r.createdAt)}`, r.confirmCount ? `${r.confirmCount} still here` : null]
    .filter(Boolean).join(' · ');
  $('#nearby').hidden = false;
  navigator.vibrate?.([180, 80, 180]);
  clearTimeout(nearbyTimer);
  nearbyTimer = setTimeout(hideNearby, 12000);
}

// ---------------- Details card ----------------
let deleteArmedTimer = null;

function wireDetail() {
  $('#detail-close').addEventListener('click', () => selectReport(null));
  document.addEventListener('keydown', (e) => e.key === 'Escape' && selectedId && selectReport(null));
  $('#detail-here').addEventListener('click', () => vote('here'));
  $('#detail-gone').addEventListener('click', () => vote('gone'));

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

async function vote(kind) {
  const id = selectedId;
  $('#detail-here').disabled = true;
  $('#detail-gone').disabled = true;
  try {
    const committed = api.voteReport(id, kind);
    const outcome = await confirmedOrPending(committed);
    votes.set(id, kind);
    if (outcome === 'ok') {
      toast(kind === 'here' ? 'Thanks for confirming' : 'Thanks, marked as gone');
    } else {
      toast('Connection is slow or offline. Your vote will be sent automatically.', 6000);
      committed.catch((err) => {
        votes.delete(id);
        toast(`Your vote couldn't be sent: ${friendlyError(err)}`, 7000);
      });
    }
  } catch (err) {
    console.error('vote failed:', err);
    if (err.code === 'permission-denied') {
      const mine = await api.myVote(id).catch(() => null);
      if (mine) votes.set(id, mine);
      toast(mine ? 'You already voted on this one' : friendlyError(err));
    } else {
      toast(friendlyError(err));
    }
  }
  if (selectedId === id) renderDetail();
}

function disarmDelete() {
  clearTimeout(deleteArmedTimer);
  const btn = $('#detail-delete');
  btn.classList.remove('armed');
  btn.textContent = 'Delete';
}

function selectReport(id, { fly = false } = {}) {
  const prev = selectedId;
  selectedId = id && liveReports().some((r) => r.id === id) ? id : null;
  $('#detail').hidden = !selectedId;
  $('#status').hidden = Boolean(selectedId) || !currentUser;
  disarmDelete();
  if (selectedId) {
    hideHint();
    const r = reports.find((x) => x.id === selectedId);
    if (fly) flyTo(r);
    renderDetail();
    if (!votes.has(r.id) && r.uid !== currentUser?.uid) {
      api.myVote(r.id).then((v) => {
        if (v) { votes.set(r.id, v); if (selectedId === r.id) renderDetail(); }
      }).catch(() => {});
    }
  }
  if (prev !== selectedId) render();
  syncPanel();
}

function renderDetail() {
  const r = reports.find((x) => x.id === selectedId);
  if (!r) return;
  const t = REPORT_TYPES[r.type] || REPORT_TYPES.enforcement;
  const mine = r.uid === currentUser?.uid;
  const expiresIn = REPORT_TTL_MS - (Date.now() - r.createdAt);

  $('#detail-dot').style.setProperty('--c', t.color);
  $('#detail-dot').innerHTML = typeIcon(r.type, 26);
  $('#detail-ttl').style.setProperty('--c', t.color);
  $('#detail-ttl').style.width = `${Math.max(0, Math.min(100, (expiresIn / REPORT_TTL_MS) * 100))}%`;
  $('#detail-title').textContent = t.label;
  $('#detail-note').textContent = r.note ? `“${r.note}”` : '';

  const meta = [timeAgo(r.createdAt)];
  if (mine) meta.unshift('Your report');
  if (r.confirmCount) meta.push(`${r.confirmCount} still here`);
  if (r.goneCount) meta.push(`${r.goneCount} say gone`);
  meta.push(`expires in ${formatDuration(expiresIn)}`);
  const me = loc.lastPosition(120000);
  if (me) meta.push(`${fmtDistance(loc.distanceM(me, r))} from you`);
  $('#detail-meta').textContent = meta.join(' · ');

  const voted = votes.get(r.id);
  const here = $('#detail-here');
  const gone = $('#detail-gone');
  here.disabled = gone.disabled = Boolean(voted) || r.pending;
  here.textContent = voted === 'here' ? '✓ You said still here' : 'Still here';
  gone.textContent = voted === 'gone' ? '✓ You said gone' : 'Gone';
  here.hidden = mine || voted === 'gone';
  gone.hidden = mine || voted === 'here';
  $('#detail-delete').hidden = !mine;
}
