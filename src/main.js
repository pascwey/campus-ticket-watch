import './style.css';
import { isConfigured } from './firebase.js';
import { $, toast, friendlyError } from './ui.js';
import {
  createMap, onMapTap, isInArea, setDraftPin, clearDraftPin,
  flyToCampus, getPosition, showMe,
} from './map.js';

let currentUser = null;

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

function openReportForm(latlng) {
  // Filled in with the reporting step.
  console.log('report at', latlng);
  setTimeout(clearDraftPin, 1500);
}

if (!isConfigured) {
  $('#setup').hidden = false;
} else {
  start();
}

async function start() {
  const { signIn, signOut, watchAuth } = await import('./auth.js');

  $('#signin-btn').addEventListener('click', async () => {
    $('#signin-error').hidden = true;
    try {
      await signIn();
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
    await signOut();
    toast('Signed out');
  });

  watchAuth((user) => {
    currentUser = user;
    const signedIn = Boolean(user);
    $('#signin').hidden = signedIn;
    $('#account-btn').hidden = !signedIn;
    $('#alerts-btn').hidden = !signedIn;
    $('#hint').hidden = !signedIn;
    if (user) {
      $('#avatar').src = user.photoURL || '/icons/icon-192.png';
      $('#account-name').textContent = user.displayName || user.email || 'you';
    }
  });
}
