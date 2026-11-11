// UI for the "Alerts" sheet.
import { $, el, toast } from './ui.js';
import { CAMPUS, RADIUS_OPTIONS_M } from './config.js';
import { getMap, isInArea, showAlertCircle, hideAlertCircle } from './map.js';
import { getPosition } from './location.js';
import {
  pushSupport, loadSettings, saveSettings, enableAlerts, disableAlerts,
  isEnabledHere, defaultSettings, onForegroundAlert,
} from './alerts.js';

let user = null;
let settings = defaultSettings();
let spotSource = null; // 'center' | 'gps' — which button set a custom spot this session
let busy = false;

const fmtRadius = (m) => (m >= 1000 ? `${m / 1000} km` : `${m} m`);

export function initAlertsPanel({ onAlertTap }) {
  const sheet = $('#alerts-sheet');
  const seg = $('#radius-seg');
  for (const m of RADIUS_OPTIONS_M) {
    seg.append(el('button', {
      class: 'seg', type: 'button', role: 'radio', 'data-radius': m,
      onclick: () => update({ radius: m }),
    }, fmtRadius(m)));
  }

  $('#alerts-btn').addEventListener('click', () => {
    sheet.showModal();
    render();
  });
  $('#alerts-close').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', hideAlertCircle);
  sheet.addEventListener('click', (e) => e.target === sheet && sheet.close());

  $('#spot-campus').addEventListener('click', () => {
    spotSource = null;
    update({ lat: CAMPUS.lat, lng: CAMPUS.lng });
  });
  $('#spot-center').addEventListener('click', () => {
    const c = getMap().getCenter();
    if (!isInArea(c)) return toast('Move the map closer to campus first');
    spotSource = 'center';
    update({ lat: c.lat, lng: c.lng });
  });
  $('#spot-gps').addEventListener('click', async () => {
    try {
      const p = await getPosition();
      if (!isInArea(p)) return toast('You are too far from campus for that');
      spotSource = 'gps';
      update({ lat: p.lat, lng: p.lng });
    } catch (err) {
      toast(err.message);
    }
  });

  $('#alerts-toggle').addEventListener('click', async () => {
    if (!user || busy) return;
    busy = true;
    render();
    try {
      if (isEnabledHere(settings)) {
        settings = await disableAlerts(user.uid, settings);
        toast('Alerts off on this device');
      } else {
        settings = await enableAlerts(user.uid, settings);
        toast('Alerts on');
      }
    } catch (err) {
      console.error('alerts toggle failed:', err);
      toast(err.message || 'Could not change alerts');
    } finally {
      busy = false;
      render();
    }
  });

  onForegroundAlert((data) => {
    toast(`${data.title || 'New report'} · ${data.body || ''}`, 6000);
    if (data.reportId) onAlertTap?.(data.reportId);
  });
}

async function update(patch) {
  settings = { ...settings, ...patch };
  render();
  try {
    settings = await saveSettings(user.uid, settings);
  } catch (err) {
    console.error('saveSettings failed:', err);
    toast('Could not save alert settings');
  }
}

export async function alertsSignedIn(u) {
  user = u;
  // Right after switching accounts Firestore may still be using the previous
  // credentials for a moment, so a permission error here is retried.
  for (let attempt = 0; ; attempt++) {
    try {
      settings = await loadSettings(u.uid);
      break;
    } catch (err) {
      if (err.code !== 'permission-denied' || attempt >= 3) {
        console.warn('loadSettings failed', err.code, err.message);
        settings = defaultSettings();
        break;
      }
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      if (user !== u) return; // signed out meanwhile
    }
  }
  $('#alerts-dot').hidden = !isEnabledHere(settings);
}

/** Stop alerts for this account on this device before signing out. */
export async function alertsSigningOut() {
  if (user && isEnabledHere(settings)) {
    try { await disableAlerts(user.uid, settings); } catch (err) { console.warn(err); }
  }
  user = null;
  settings = defaultSettings();
  $('#alerts-dot').hidden = true;
}

async function render() {
  const enabled = isEnabledHere(settings);
  const support = await pushSupport();
  const toggle = $('#alerts-toggle');

  $('#alerts-dot').hidden = !enabled;
  $('#ios-hint').hidden = support.reason !== 'ios-not-installed';
  toggle.setAttribute('aria-checked', String(enabled));
  toggle.disabled = busy || (!enabled && !support.ok);

  for (const b of $('#radius-seg').children) {
    b.setAttribute('aria-checked', String(Number(b.dataset.radius) === settings.radius));
  }
  const atCampus = Math.abs(settings.lat - CAMPUS.lat) < 1e-5 && Math.abs(settings.lng - CAMPUS.lng) < 1e-5;
  $('#spot-campus').setAttribute('aria-checked', String(atCampus));
  $('#spot-center').setAttribute('aria-checked', String(!atCampus && spotSource === 'center'));
  $('#spot-gps').setAttribute('aria-checked', String(!atCampus && spotSource === 'gps'));
  showAlertCircle(settings.lat, settings.lng, settings.radius);

  const where = atCampus ? 'campus' : 'your spot';
  const status = $('#alerts-status');
  if (enabled) status.textContent = `On · reports within ${fmtRadius(settings.radius)} of ${where}`;
  else if (support.reason === 'ios-not-installed') status.textContent = 'Needs the Home Screen app on iPhone';
  else if (support.reason === 'denied') status.textContent = 'Blocked in browser settings';
  else if (support.reason === 'not-configured') status.textContent = 'Not set up on this server yet';
  else if (support.reason === 'unsupported') status.textContent = 'Not supported in this browser';
  else status.textContent = 'Off';
}
