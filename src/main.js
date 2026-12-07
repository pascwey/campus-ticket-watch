import '@fontsource-variable/nunito';
import './style.css';
import { isConfigured } from './firebase.js';
import * as authApi from './auth.js';
import * as reportsApi from './reports.js';
import * as loc from './location.js';
import { registerServiceWorker, isIOS } from './pwa.js';
import { makeSwipeable } from './swipe.js';
import { initAlertsPanel, alertsSignedIn, alertsSigningOut } from './alertsPanel.js';
import {
  CAMPUS, REPORT_TYPES, REPORT_TTL_MS, FRESH_MS, NOTE_MAX, NEARBY_WARN_M, typeIcon,
  BURST_MAX, BURST_WINDOW_MS, EDIT_WINDOW_MS, EDIT_MAX_MOVE_M, DUPLICATE_RADIUS_M, DUPLICATE_WINDOW_MS,
} from './config.js';
import { $, el, toast, timeAgo, formatDuration, friendlyError } from './ui.js';
import { Timestamp } from 'firebase/firestore';
import {
  createMap, onMapTap, onUserPan, isInArea, setDraftPin, clearDraftPin, flyToCampus, flyTo, centerOn, setMe,
  upsertReportMarker, removeReportMarker, reportMarkerIds, setViewOffset, getMap,
} from './map.js';

const api = { ...authApi, ...reportsApi };

let currentUser = null;
let reports = [];            // reports from the last 2 h, newest first
let unsubscribeReports = null;
let limits = null;           // mirrors limits/{uid}: { windowStart, count, lastReportAt }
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

// Until the user moves the map themselves, keep RIT Kosovo centred in the visible area
// even when the bottom panel changes height (e.g. report cards load a moment later).
let autoCentered = false;
let recentering = false;
let lastOffset = null;
function centerCampusAuto() {
  recentering = true;
  flyToCampus({ animate: false });
  recentering = false;
  autoCentered = true;
}
getMap().on('movestart', () => {
  if (!recentering) autoCentered = false;
});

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
  const offset = wide ? 0 : Math.round((h - topH) / 2);
  setViewOffset(offset);
  if (autoCentered && lastOffset !== null && offset !== lastOffset) centerCampusAuto();
  lastOffset = offset;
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
    if (err.code === 'denied') showLocationHelp();
    else toast(err.message);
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
  if (handleMoveTap(latlng)) return; // moving the pin of a report being fixed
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
  wireHandles();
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
      centerCampusAuto(); // open on RIT Kosovo, centred in the visible map
    }
    refreshLimits();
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
    if (err.code === 'denied') showLocationHelp({ reporting: true });
    else showHint(`${err.message} Tap the map where it is.`);
  } finally {
    btn.disabled = false;
    label.textContent = 'Report';
  }
}

let cooldownTimer = null;
let moving = null; // an edit waiting for the user to tap the pin's new spot

async function refreshLimits() {
  if (!currentUser) return;
  try {
    limits = await api.getLimits(currentUser.uid);
  } catch {
    /* offline: keep what we have */
  }
}

/** Optimistic local update so the countdown is right even before the server answers. */
function noteLocalPost() {
  const now = Date.now();
  const over = !limits?.windowStart || now > limits.windowStart.toMillis() + BURST_WINDOW_MS;
  limits = over
    ? { windowStart: Timestamp.fromMillis(now), count: 1, lastReportAt: now }
    : { ...limits, count: limits.count + 1, lastReportAt: now };
}

function wireReportForm() {
  const sheet = $('#report-sheet');
  const form = $('#report-form');
  const note = $('#note');

  note.addEventListener('input', () => ($('#note-count').textContent = `${note.value.length}/${NOTE_MAX}`));
  form.addEventListener('change', updateSubmitState);
  $('#report-cancel').addEventListener('click', () => sheet.close());
  $('#report-pick').addEventListener('click', () => {
    if (draft?.editId) {
      moving = { ...draft, type: form.elements.type.value || draft.type, note: note.value };
      sheet.close();
      showHint('Tap the new spot (up to 200 m away)', 8000);
    } else {
      sheet.close();
      showHint('Tap the map where it is');
    }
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
    const text = note.value.slice(0, NOTE_MAX);
    const errorEl = $('#report-error');
    errorEl.hidden = true;
    if (/(https?:\/\/|www\.)/i.test(text)) {
      errorEl.textContent = "Links aren't allowed in notes.";
      errorEl.hidden = false;
      return;
    }
    if (draft.editId) return saveEdit(type, text);

    // Foolproofing: no duplicate pins, no "clear" next to an active report.
    const decision = await checkBeforePosting(type, draft);
    if (decision === 'done') return sheet.close();
    if (decision === 'post') await postReport(type, text);
  });
}

const PIN_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="10" r="2.5"/></svg>';

/**
 * Location was refused without a prompt: the phone/browser blocks it for this site.
 * Show exactly where to turn it on, and offer tapping the map instead.
 */
async function showLocationHelp({ reporting = false } = {}) {
  const android = /android/i.test(navigator.userAgent);
  const steps = isIOS
    ? [
        'Your iPhone is blocking location for websites, so Ticket Watch can’t ask.',
        '1. Settings → Privacy & Security → Location Services: make sure it’s On.',
        '2. In that list, tap Safari Websites → While Using the App.',
        '3. Settings → Apps → Safari → Location → Ask (older iPhones: Settings → Safari → Location).',
        '4. Close Ticket Watch completely and open it again.',
      ]
    : android
      ? [
          'Your phone is blocking location for this site.',
          '1. Phone Settings → Location: make sure it’s On.',
          '2. In Chrome, tap ⋮ → Settings → Site settings → Location, and allow campus-ticket-watch.web.app.',
          '   Installed app: long-press its icon → App info → Permissions → Location → Allow.',
          '3. Reload Ticket Watch.',
        ]
      : [
          'Your browser is blocking location for this site.',
          '1. Click the icon left of the address bar → Site settings → Location → Allow.',
          '2. Reload the page.',
        ];
  const choice = await decide({
    icon: PIN_ICON,
    title: 'Location is turned off',
    body: steps.join('\n') + (reporting ? '\n\nYou can still report by tapping the map where it is.' : ''),
    primary: reporting ? 'Tap the map instead' : 'OK',
  });
  if (choice === 'primary' && reporting) showHint('Tap the map where it is');
}

/** Small prompt with up to two choices. Resolves 'primary', 'secondary' or null (cancel). */
function decide({ type, icon, title, body, primary, secondary, danger = false }) {
  const dlg = $('#decide-sheet');
  const t = REPORT_TYPES[type];
  $('#decide-icon').style.setProperty('--c', t ? t.color : 'var(--brand)');
  $('#decide-icon').innerHTML = icon || typeIcon(type, 24);
  $('#decide-title').textContent = title;
  $('#decide-body').textContent = body;
  $('#decide-primary').textContent = primary;
  $('#decide-secondary').textContent = secondary || '';
  $('#decide-secondary').hidden = !secondary;
  $('#decide-primary').classList.toggle('danger-fill', danger);
  dlg.showModal();
  return new Promise((resolve) => {
    const handlers = {
      primary: () => done('primary'),
      secondary: () => done('secondary'),
      cancel: () => done(null),
    };
    const onClose = () => { cleanup(); resolve(null); }; // Esc or backdrop
    function cleanup() {
      $('#decide-primary').removeEventListener('click', handlers.primary);
      $('#decide-secondary').removeEventListener('click', handlers.secondary);
      $('#decide-cancel').removeEventListener('click', handlers.cancel);
      dlg.removeEventListener('close', onClose);
    }
    function done(v) {
      cleanup();
      dlg.close();
      resolve(v);
    }
    $('#decide-primary').addEventListener('click', handlers.primary);
    $('#decide-secondary').addEventListener('click', handlers.secondary);
    $('#decide-cancel').addEventListener('click', handlers.cancel);
    dlg.addEventListener('close', onClose);
  });
}

/**
 * Before posting: is this already on the map? Returns 'post', 'done' (handled another
 * way, e.g. confirmed the existing report) or 'cancel'.
 */
async function checkBeforePosting(type, spot) {
  const now = Date.now();
  const uid = currentUser.uid;
  const near = liveReports()
    .map((r) => ({ r, d: loc.distanceM(spot, r) }))
    .filter((x) => x.d <= DUPLICATE_RADIUS_M)
    .sort((a, b) => a.d - b.d);

  // 1. The same thing was reported here recently.
  const same = near.find((x) => x.r.type === type && now - x.r.createdAt <= DUPLICATE_WINDOW_MS);
  if (same) {
    const { r, d } = same;
    const t = REPORT_TYPES[type];
    if (r.uid === uid) {
      const canFix = api.isEditable(r, uid);
      const choice = await decide({
        type, title: 'You already reported this',
        body: `Your report from ${timeAgo(r.createdAt)} is ${fmtDistance(d)} from here.${canFix ? ' You can fix it instead of posting again.' : ''}`,
        primary: canFix ? 'Fix my report' : 'Show my report',
      });
      if (choice !== 'primary') return 'cancel';
      $('#report-sheet').close();
      if (canFix) startEdit(r);
      else selectReport(r.id, { fly: true });
      return 'done';
    }
    const voted = votes.get(r.id) || (await api.myVote(r.id).catch(() => null));
    const choice = await decide({
      type, title: 'Already reported',
      body: `${t.label} was reported ${fmtDistance(d)} from here ${timeAgo(r.createdAt)}.` +
        (voted ? ' You already voted on it.' : ' Confirm it instead of adding a second pin.'),
      primary: voted ? 'Show it' : "Yes, it's still there",
      secondary: 'Post a separate report',
    });
    if (choice === 'secondary') return 'post';
    if (choice !== 'primary') return 'cancel';
    $('#report-sheet').close();
    if (!voted) {
      try {
        const outcome = await confirmedOrPending(api.voteReport(r.id, 'here'));
        votes.set(r.id, 'here');
        toast(outcome === 'ok' ? 'Thanks for confirming' : 'Connection is slow or offline. Your vote will be sent automatically.');
      } catch (err) {
        toast(friendlyError(err));
      }
    }
    selectReport(r.id, { fly: true });
    return 'done';
  }

  // 2. "Looks clear" right next to active enforcement or tickets: offer to mark it gone.
  if (type === 'clear') {
    const conflicts = near.filter((x) => x.r.type !== 'clear');
    if (conflicts.length) {
      const first = conflicts[0];
      const t = REPORT_TYPES[first.r.type];
      const many = conflicts.length > 1;
      const choice = await decide({
        type: first.r.type,
        title: many ? `${conflicts.length} reports here` : `${t.short} reported here`,
        body: `${t.label} was reported ${fmtDistance(first.d)} from here ${timeAgo(first.r.createdAt)}. If it's over, mark it gone so everyone sees the street is clear.`,
        primary: many ? 'Mark them gone' : 'Mark it gone',
        secondary: 'Just post "Looks clear"',
      });
      if (choice === 'secondary') return 'post';
      if (choice !== 'primary') return 'cancel';
      $('#report-sheet').close();
      for (const { r } of conflicts) {
        try {
          if (r.uid === uid) {
            await api.deleteReport(r.id); // your own report: just remove it
            continue;
          }
          const mine = votes.get(r.id) || (await api.myVote(r.id).catch(() => null));
          if (mine) continue; // one vote per person
          await confirmedOrPending(api.voteReport(r.id, 'gone'));
          votes.set(r.id, 'gone');
        } catch (err) {
          console.warn('mark gone failed', err);
        }
      }
      toast('Thanks! Marked as gone.');
      return 'done';
    }
  }
  return 'post';
}

async function postReport(type, text) {
  const sheet = $('#report-sheet');
  const errorEl = $('#report-error');
  const submit = $('#report-submit');
  submit.disabled = true;
  submit.textContent = 'Posting…';
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const { committed } = api.createReport({ type, note: text, lat: draft.lat, lng: draft.lng, limits });
        const outcome = await confirmedOrPending(committed);
        noteLocalPost();
        sheet.close();
        if (outcome === 'ok') {
          toast('Posted. Students nearby will be alerted.');
          refreshLimits();
        } else {
          // Saved on this device; Firestore sends it when the connection is back.
          toast('Connection is slow or offline. Your report will post automatically.', 6000);
          committed
            .then(() => toast('Your report is posted. Students nearby will be alerted.'))
            .catch((err) => {
              console.error('createReport failed later:', err);
              toast(`Your report couldn't be posted: ${friendlyError(err)}`, 7000);
            })
            .finally(refreshLimits);
        }
        return;
      } catch (err) {
        // Our view of the limit window can be a moment out of date (e.g. it just rolled
        // over on the server). Refresh it and retry once if posting is actually allowed.
        if (err.code === 'permission-denied' && attempt === 0) {
          await refreshLimits();
          if (api.nextAllowedAt(limits) <= Date.now()) continue;
        }
        throw err;
      }
    }
  } catch (err) {
    console.error('createReport failed:', err);
    errorEl.textContent = friendlyError(err);
    errorEl.hidden = false;
    refreshLimits().then(updateSubmitState);
  } finally {
    submit.textContent = 'Post report';
    updateSubmitState();
  }
}

/** Owner opens their own report to fix it. */
function startEdit(r) {
  if (!api.isEditable(r, currentUser?.uid)) {
    toast("This report can't be changed any more.");
    return;
  }
  selectReport(null);
  setDraftPin(r);
  openReportForm({
    lat: r.lat, lng: r.lng, source: 'edit', editId: r.id,
    origin: { lat: r.lat, lng: r.lng }, createdAt: r.createdAt, type: r.type, note: r.note,
  });
}

async function saveEdit(type, text) {
  const sheet = $('#report-sheet');
  const errorEl = $('#report-error');
  const submit = $('#report-submit');
  submit.disabled = true;
  submit.textContent = 'Saving…';
  try {
    const committed = api.updateReport(draft.editId, { type, note: text, lat: draft.lat, lng: draft.lng });
    const outcome = await confirmedOrPending(committed);
    sheet.close();
    if (outcome === 'ok') {
      toast('Report updated');
    } else {
      toast('Connection is slow or offline. Your change will be saved automatically.', 6000);
      committed.catch((err) => toast(`Your change couldn't be saved: ${friendlyError(err)}`, 7000));
    }
  } catch (err) {
    console.error('updateReport failed:', err);
    errorEl.textContent = err.code === 'permission-denied'
      ? "This report can't be changed any more (10 minutes have passed, or someone already voted on it)."
      : friendlyError(err);
    errorEl.hidden = false;
  } finally {
    submit.textContent = 'Save changes';
    updateSubmitState();
  }
}

/** Map tap while moving a pin during an edit. Returns true if it handled the tap. */
function handleMoveTap(latlng) {
  if (!moving) return false;
  const spot = { lat: latlng.lat, lng: latlng.lng };
  if (!isInArea(spot) || loc.distanceM(spot, moving.origin) > EDIT_MAX_MOVE_M) {
    toast('Too far. You can move it up to 200 m.');
    return true;
  }
  const d = { ...moving, ...spot, moved: true };
  moving = null;
  hideHint();
  setDraftPin(spot);
  openReportForm(d);
  return true;
}

function fmtDistance(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`;
}

function openReportForm(d) {
  draft = d;
  const form = $('#report-form');
  form.reset();
  if (d.type) form.elements.type.value = d.type;
  $('#note').value = d.note || '';
  $('#note-count').textContent = `${$('#note').value.length}/${NOTE_MAX}`;
  $('#report-error').hidden = true;
  const editing = Boolean(d.editId);
  $('#report-title').textContent = editing ? 'Fix your report' : 'What do you see?';
  if (editing) {
    const left = EDIT_WINDOW_MS - (Date.now() - d.createdAt);
    $('#report-where').textContent = `${d.moved ? 'Pin moved. ' : ''}You can fix it for ${formatDuration(left)} more.`;
  } else if (d.source === 'gps') {
    $('#report-where').textContent = d.accuracy > 40 ? `At your location (±${Math.round(d.accuracy)} m).` : 'At your location.';
  } else {
    const m = loc.distanceM(d, CAMPUS);
    $('#report-where').textContent = m < 150 ? 'On campus.' : `${fmtDistance(m)} from campus.`;
  }
  $('#report-pick').hidden = !(d.source === 'gps' || editing);
  $('#report-pick').textContent = editing ? 'Move pin' : 'Choose on map instead';
  $('#report-submit').textContent = editing ? 'Save changes' : 'Post report';
  $('#report-sheet').showModal();
  updateSubmitState();
  clearInterval(cooldownTimer);
  cooldownTimer = setInterval(updateSubmitState, 1000);
}

function updateSubmitState() {
  const hasType = Boolean($('#report-form').elements.type.value);
  if (draft?.editId) { // edits aren't rate-limited
    $('#report-submit').disabled = !hasType;
    $('#cooldown').hidden = true;
    return;
  }
  const left = api.nextAllowedAt(limits) - Date.now();
  const waiting = left > 0;
  $('#report-submit').disabled = waiting || !hasType;
  $('#cooldown').hidden = !waiting;
  if (waiting) {
    const s = Math.ceil(left / 1000);
    const when = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('#cooldown').textContent = api.waitReason(limits) === 'burst'
      ? `You've posted ${BURST_MAX} reports in 15 minutes. You can post again in ${when}.`
      : `You can post again in ${when}.`;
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

function wireDetail() {
  $('#detail-close').addEventListener('click', () => selectReport(null));
  $('#detail-edit').addEventListener('click', () => {
    const r = reports.find((x) => x.id === selectedId);
    if (r) startEdit(r);
  });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && selectedId && selectReport(null));
  $('#detail-here').addEventListener('click', () => vote('here'));
  $('#detail-gone').addEventListener('click', () => vote('gone'));

  $('#detail-delete').addEventListener('click', async () => {
    const id = selectedId;
    const r = reports.find((x) => x.id === id);
    if (!r) return;
    const choice = await decide({
      type: r.type, title: 'Delete your report?',
      body: 'It disappears from the map for everyone.',
      primary: 'Delete report', danger: true,
    });
    if (choice !== 'primary') return;
    const btn = $('#detail-delete');
    btn.disabled = true;
    try {
      const outcome = await confirmedOrPending(api.deleteReport(id));
      if (selectedId === id) selectReport(null);
      toast(outcome === 'ok' ? 'Report deleted' : 'Connection is slow or offline. It will be deleted automatically.');
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      btn.disabled = false; // was left disabled after a delete, breaking the next one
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
  $('#detail-delete').disabled = false;
}

/** Grab handles: drag down to close dialogs/details; drag or tap to fold the report cards. */
function wireHandles() {
  for (const id of ['report-sheet', 'alerts-sheet', 'account-sheet', 'decide-sheet']) {
    const dlg = $('#' + id);
    makeSwipeable(dlg, dlg.querySelector('.grabber'), { onDown: () => dlg.close() });
  }
  makeSwipeable($('#detail'), $('#detail .grabber'), { onDown: () => selectReport(null) });
  const status = $('#status');
  const fold = (on) => {
    status.classList.toggle('collapsed', on);
    syncPanel();
  };
  makeSwipeable(status, status.querySelector('.grabber'), {
    onDown: () => fold(true),
    onUp: () => fold(false),
    onTap: () => fold(!status.classList.contains('collapsed')),
  });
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
  const canFix = api.isEditable(r, currentUser?.uid);
  $('#detail-edit').hidden = !canFix;
  if (canFix) $('#detail-edit').textContent = `Edit · ${formatDuration(EDIT_WINDOW_MS - (Date.now() - r.createdAt))}`;
}
