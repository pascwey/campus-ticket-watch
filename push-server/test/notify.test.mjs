// Push server tests against the Firestore emulator, with FCM replaced by a recorder.
// Run (emulator on 8085):  FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 GCLOUD_PROJECT=demo-push-test npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import { geohashForLocation } from 'geofire-common';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Set FIRESTORE_EMULATOR_HOST (tests must not touch a real project)');
const { db, messaging } = await import('../lib/firebase.js');
const { idTokens } = await import('../lib/idtoken.js');
const { default: handler } = await import('../api/notify.js');

const CAMPUS = { lat: 42.6703704, lng: 21.1922821 };
const offset = (m) => ({ lat: CAMPUS.lat + m / 111320, lng: CAMPUS.lng }); // m metres north of campus

let sentTokens = [];
const DEAD = 'token-dead';
// Fake FCM: records tokens; the "dead" token fails like an uninstalled app.
messaging.sendEach = async (msgs) => ({
  responses: msgs.map((m) => {
    if (m.token === DEAD) return { success: false, error: { code: 'messaging/registration-token-not-registered' } };
    sentTokens.push(m.token);
    return { success: true };
  }),
});
idTokens.verify = async (t) => ({ uid: t }); // the "token" is just the uid in tests

async function clear() {
  const cols = ['reports', 'subscribers'];
  for (const c of cols) for (const d of (await db.collection(c).get()).docs) await d.ref.delete();
}
async function subscriber(uid, pos, radius, tokens, extra = {}) {
  await db.collection('subscribers').doc(uid).set({
    lat: pos.lat, lng: pos.lng, geohash: geohashForLocation([pos.lat, pos.lng], 10), radius, tokens, ...extra,
  });
}
async function report(id, uid, type, pos = CAMPUS) {
  await db.collection('reports').doc(id).set({
    uid, type, note: 'gate 2', lat: pos.lat, lng: pos.lng, createdAt: Timestamp.now(), confirmCount: 0, goneCount: 0,
  });
}
function call(reportId, uid) {
  return new Promise((resolve) => {
    const res = {
      headers: {}, statusCode: 200,
      setHeader() {}, status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ status: this.statusCode, body }); }, end() { resolve({ status: this.statusCode }); },
    };
    handler({ method: 'POST', headers: { authorization: `Bearer ${uid}` }, body: { reportId } }, res);
  });
}

beforeEach(async () => {
  sentTokens = [];
  await clear();
});

test('alerts the right people: in radius, not the reporter, not recently alerted', async () => {
  await subscriber('near', offset(200), 500, ['t-near']);            // 200 m, radius 500 -> yes
  await subscriber('far', offset(1500), 500, ['t-far']);             // 1.5 km, radius 500 -> no
  await subscriber('wide', offset(1200), 2000, ['t-wide']);          // 1.2 km, radius 2 km -> yes
  await subscriber('reporter', CAMPUS, 500, ['t-reporter']);         // own report -> no
  await subscriber('recent', offset(100), 500, ['t-recent'], { lastPushAt: Timestamp.now() }); // alerted <1 min ago -> no
  await subscriber('off', offset(100), 500, []);                     // alerts turned off -> no
  await report('r1', 'reporter', 'enforcement');

  const { status, body } = await call('r1', 'reporter');
  assert.equal(status, 200);
  assert.deepEqual(sentTokens.sort(), ['t-near', 't-wide']);
  assert.equal(body.sent, 2);
});

test('each report alerts only once', async () => {
  await subscriber('near', offset(200), 500, ['t-near']);
  await report('r1', 'reporter', 'tickets');
  await call('r1', 'reporter');
  const again = await call('r1', 'reporter');
  assert.equal(again.body.alreadyNotified, true);
  assert.deepEqual(sentTokens, ['t-near']);
});

test('one alert per person per minute', async () => {
  await subscriber('near', offset(200), 500, ['t-near']);
  await report('r1', 'alice', 'enforcement');
  await report('r2', 'bob', 'tickets');
  await call('r1', 'alice');
  await call('r2', 'bob'); // seconds later: "near" was just alerted
  assert.deepEqual(sentTokens, ['t-near']);
  const s = (await db.collection('subscribers').doc('near').get()).data();
  assert.ok(s.lastPushAt, 'lastPushAt recorded');
});

test('"Looks clear" does not buzz anyone', async () => {
  await subscriber('near', offset(200), 500, ['t-near']);
  await report('r1', 'alice', 'clear');
  const { body } = await call('r1', 'alice');
  assert.equal(body.silent, true);
  assert.deepEqual(sentTokens, []);
});

test('only the reporter can trigger alerts for their report', async () => {
  await subscriber('near', offset(200), 500, ['t-near']);
  await report('r1', 'alice', 'enforcement');
  const { status } = await call('r1', 'mallory');
  assert.equal(status, 403);
  assert.deepEqual(sentTokens, []);
});

test('dead phone tokens are removed', async () => {
  await subscriber('near', offset(200), 500, ['t-near', DEAD]);
  await report('r1', 'alice', 'enforcement');
  await call('r1', 'alice');
  const s = (await db.collection('subscribers').doc('near').get()).data();
  assert.deepEqual(s.tokens, ['t-near']);
});
