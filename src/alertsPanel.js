// UI for the "Push alerts" sheet.
import { $, el, toast } from './ui.js';
import { CAMPUS, RADIUS_OPTIONS_M } from './config.js';
import { getMap, isInArea, getPosition, showAlertCircle, hideAlertCircle } from './map.js';
import {
  pushSupport, loadSettings, saveSettings, enableAlerts, disableAlerts,
  isEnabledHere, defaultSettings, onForegroundAlert,
} from './alerts.js';

let user = null;
let settings = defaultSettings();
let busy = false;

export function initAlertsPanel({ onAlertTap }) {
  const sheet = $('#alerts-sheet');
  const radius = $('#radius');
  for (const m of RADIUS_OPTIONS_M) {
    radius.append(el('option', { value: m }, m >= 1000 ? `${m / 1000} km` : `${m} m`));
  }

  $('#alerts-btn').addEventListener('click', async () => {
    sheet.showModal();
    await render();
  });
  $('#alerts-close').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', hideAlertCircle);
  sheet.addEventListener('click', (e) => e.target === sheet && sheet.close());

  radius.addEventListener('change', () => update({ radius: Number(radius.value) }));
  $('#spot-campus').addEventListener('click', () => update({ lat: CAMPUS.lat, lng: CAMPUS.lng }));
  $('#spot-center').addEventListener('click', () => {
    const c = getMap().getCenter();
    if (!isInArea(c)) return toast('Move the map closer to campus first.');
    update({ lat: c.lat, lng: c.lng });
  });
  $('#spot-gps').addEventListener('click', async () => {
    try {
      const p = await getPosition();
      if (!isInArea(p)) return toast('You are too far from campus for that.');
      update({ lat: p.lat, lng: p.lng });
    } catch (err) {
      toast(err.message);
    }
  });

  $('#alerts-toggle').addEventListener('click', async () => {
    if (!user || busy) return;
    busy = true;
    $('#alerts-toggle').disabled = true;
    try {
      if (isEnabledHere(settings)) {
        settings = await disableAlerts(user.uid, settings);
        toast('Alerts turned off on this device');
      } else {
        settings = await enableAlerts(user.uid, settings);
        toast('Alerts are on! You’ll be notified about reports near your spot.');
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
    toast(`${data.title || 'New report'} — ${data.body || ''}`, 6000);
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
  try {
    settings = await loadSettings(u.uid);
  } catch (err) {
    console.warn('loadSettings failed', err);
    settings = defaultSettings();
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
  const status = $('#alerts-status');

  $('#alerts-dot').hidden = !enabled;
  $('#ios-hint').hidden = support.reason !== 'ios-not-installed';
  $('#radius').value = String(settings.radius);
  const atCampus = Math.abs(settings.lat - CAMPUS.lat) < 1e-5 && Math.abs(settings.lng - CAMPUS.lng) < 1e-5;
  $('#spot-label').textContent = atCampus ? 'Campus' : 'Custom spot';
  showAlertCircle(settings.lat, settings.lng, settings.radius);

  toggle.disabled = busy || (!enabled && !support.ok);
  toggle.textContent = enabled ? 'Turn off alerts' : 'Turn on alerts';
  toggle.classList.toggle('primary', !enabled);

  if (enabled) status.textContent = 'Alerts are on for this device.';
  else if (support.reason === 'ios-not-installed') status.textContent = 'Install the app to get alerts on iPhone.';
  else if (support.reason === 'denied') status.textContent = 'Notifications are blocked for this site. Allow them in your browser’s site settings, then reload.';
  else if (support.reason === 'not-configured') status.textContent = 'Push alerts aren’t set up on this server yet.';
  else if (support.reason === 'unsupported') status.textContent = 'This browser can’t receive push alerts.';
  else status.textContent = 'Get a notification when someone reports enforcement near your spot — even when the app is closed.';
}
