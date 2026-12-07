// Firestore security rules tests. Run: npm run test:rules (needs Java for the emulator)
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch,
  serverTimestamp, increment, Timestamp,
} from 'firebase/firestore';

const CAMPUS = { lat: 42.6703704, lng: 21.1922821 };
let env;

before(async () => {
  env = await initializeTestEnvironment({
    // Separate project id so clearing data never touches the dev emulator's 'demo-ticket-watch' data.
    projectId: 'demo-ticket-watch-rules-test',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env?.cleanup());
beforeEach(() => env.clearFirestore());

const dbAs = (uid) => env.authenticatedContext(uid).firestore();

// limit: what to write into limits/{uid}. Default = start a new 15-minute window.
function reportBatch(db, uid, overrides = {}, id = undefined, limit = { windowStart: serverTimestamp(), count: 1 }) {
  const ref = id ? doc(db, 'reports', id) : doc(collection(db, 'reports'));
  const batch = writeBatch(db);
  batch.set(ref, {
    uid, type: 'enforcement', note: 'by the gate', ...CAMPUS,
    createdAt: serverTimestamp(), confirmCount: 0, goneCount: 0, ...overrides,
  });
  batch.set(doc(db, 'limits', uid), { lastReportAt: serverTimestamp(), lastReportId: ref.id, ...limit });
  return { ref, batch };
}

async function seedReport(id, data = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'reports', id), {
      uid: 'alice', type: 'enforcement', note: '', ...CAMPUS,
      createdAt: Timestamp.now(), confirmCount: 0, goneCount: 0, ...data,
    });
  });
}

// ---------- reading ----------
test('signed-out users cannot read reports', async () => {
  await seedReport('r1');
  await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'reports')));
});

test('signed-in users can read all reports', async () => {
  await seedReport('r1');
  await assertSucceeds(getDocs(collection(dbAs('bob'), 'reports')));
});

// ---------- creating ----------
test('can create a valid report together with the rate-limit doc', async () => {
  await assertSucceeds(reportBatch(dbAs('alice'), 'alice').batch.commit());
});

test('cannot create a report without updating the rate-limit doc', async () => {
  const db = dbAs('alice');
  await assertFails(setDoc(doc(db, 'reports', 'x'), {
    uid: 'alice', type: 'enforcement', note: '', ...CAMPUS, createdAt: serverTimestamp(), confirmCount: 0, goneCount: 0,
  }));
});

test('cannot create a report as someone else', async () => {
  const db = dbAs('mallory');
  const ref = doc(collection(db, 'reports'));
  const batch = writeBatch(db);
  batch.set(ref, { uid: 'alice', type: 'enforcement', note: '', ...CAMPUS, createdAt: serverTimestamp(), confirmCount: 0, goneCount: 0 });
  batch.set(doc(db, 'limits', 'mallory'), { lastReportAt: serverTimestamp(), lastReportId: ref.id, windowStart: serverTimestamp(), count: 1 });
  await assertFails(batch.commit());
});

test('rejects notes over 80 characters, bad types, far-away pins, extra fields', async () => {
  await assertFails(reportBatch(dbAs('a1'), 'a1', { note: 'x'.repeat(81) }).batch.commit());
  await assertFails(reportBatch(dbAs('a2'), 'a2', { type: 'officer-name' }).batch.commit());
  await assertFails(reportBatch(dbAs('a3'), 'a3', { lat: 48.85, lng: 2.35 }).batch.commit());
  await assertFails(reportBatch(dbAs('a7'), 'a7', { lat: 42.635, lng: 21.19 }).batch.commit()); // ~4 km south of campus: outside
  await assertSucceeds(reportBatch(dbAs('a8'), 'a8', { lat: 42.66, lng: 21.2 }).batch.commit()); // ~1.3 km from campus
  await assertFails(reportBatch(dbAs('a4'), 'a4', { photoUrl: 'http://x' }).batch.commit());
  await assertFails(reportBatch(dbAs('a5'), 'a5', { confirmCount: 99 }).batch.commit());
  await assertSucceeds(reportBatch(dbAs('a6'), 'a6', { note: 'x'.repeat(80) }).batch.commit());
});

test('rejects links in notes', async () => {
  await assertFails(reportBatch(dbAs('l1'), 'l1', { note: 'free stuff at https://spam.example' }).batch.commit());
  await assertFails(reportBatch(dbAs('l2'), 'l2', { note: 'see WWW.spam.example' }).batch.commit());
  await assertSucceeds(reportBatch(dbAs('l3'), 'l3', { note: 'white car, gate 2' }).batch.commit());
});

const ago = (ms) => Timestamp.fromMillis(Date.now() - ms);
async function setLimits(uid, data) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'limits', uid), { lastReportId: 'old', ...data });
  });
}
async function getLimits(uid) {
  let d;
  await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), 'limits', uid))).data(); });
  return d;
}

test('rate limit: 30 s between reports (stops double posts)', async () => {
  const db = dbAs('alice');
  await assertSucceeds(reportBatch(db, 'alice').batch.commit());
  const lim = await getLimits('alice');
  // Immediately again, continuing the same window: too soon.
  await assertFails(reportBatch(db, 'alice', {}, undefined, { windowStart: lim.windowStart, count: 2 }).batch.commit());
});

test('rate limit: up to 3 reports per 15-minute window', async () => {
  const db = dbAs('alice');
  const start = ago(5 * 60 * 1000);
  await setLimits('alice', { windowStart: start, count: 1, lastReportAt: ago(60 * 1000) });
  await assertSucceeds(reportBatch(db, 'alice', {}, undefined, { windowStart: start, count: 2 }).batch.commit());
  await setLimits('alice', { windowStart: start, count: 2, lastReportAt: ago(60 * 1000) });
  await assertSucceeds(reportBatch(db, 'alice', {}, undefined, { windowStart: start, count: 3 }).batch.commit());
  await setLimits('alice', { windowStart: start, count: 3, lastReportAt: ago(60 * 1000) });
  // 4th in the window: blocked, and you can't cheat by "starting a new window" early.
  await assertFails(reportBatch(db, 'alice', {}, undefined, { windowStart: start, count: 4 }).batch.commit());
  await assertFails(reportBatch(db, 'alice').batch.commit());
});

test('rate limit: a new window starts after 15 minutes', async () => {
  const db = dbAs('alice');
  await setLimits('alice', { windowStart: ago(16 * 60 * 1000), count: 3, lastReportAt: ago(2 * 60 * 1000) });
  await assertSucceeds(reportBatch(db, 'alice').batch.commit());
});

test('rate limit: counter cannot be faked', async () => {
  const db = dbAs('alice');
  const start = ago(5 * 60 * 1000);
  await setLimits('alice', { windowStart: start, count: 2, lastReportAt: ago(60 * 1000) });
  await assertFails(reportBatch(db, 'alice', {}, undefined, { windowStart: start, count: 1 }).batch.commit()); // going backwards
  await assertFails(reportBatch(db, 'alice', {}, undefined, { windowStart: ago(20 * 60 * 1000), count: 1 }).batch.commit()); // fake old window
});

test('rate limit: old-format limits docs still work', async () => {
  await setLimits('legacy', { lastReportAt: ago(10 * 60 * 1000) }); // no windowStart/count
  await assertSucceeds(reportBatch(dbAs('legacy'), 'legacy').batch.commit());
});

test('rate-limit doc cannot be deleted or faked', async () => {
  const db = dbAs('alice');
  await assertSucceeds(reportBatch(db, 'alice').batch.commit());
  await assertFails(deleteDoc(doc(db, 'limits', 'alice')));
  await assertFails(setDoc(doc(db, 'limits', 'alice'), { lastReportAt: Timestamp.fromMillis(0), lastReportId: 'zzz', windowStart: Timestamp.fromMillis(0), count: 1 }));
  await assertFails(getDoc(doc(dbAs('bob'), 'limits', 'alice')));
});

// ---------- "Still here" ----------
function voteBatch(db, uid, reportId, vote = 'here', counterVote = vote) {
  const ref = doc(db, 'reports', reportId);
  const batch = writeBatch(db);
  batch.set(doc(ref, 'confirms', uid), { at: serverTimestamp(), vote });
  batch.update(ref, counterVote === 'here'
    ? { confirmCount: increment(1), lastConfirmedAt: serverTimestamp() }
    : { goneCount: increment(1), lastGoneAt: serverTimestamp() });
  return batch;
}
const confirmBatch = (db, uid, reportId) => voteBatch(db, uid, reportId, 'here');

test('others can confirm once; owner cannot confirm own report', async () => {
  await seedReport('r1');
  await assertSucceeds(confirmBatch(dbAs('bob'), 'bob', 'r1').commit());
  await assertFails(confirmBatch(dbAs('bob'), 'bob', 'r1').commit());
  await assertFails(confirmBatch(dbAs('alice'), 'alice', 'r1').commit());
  await assertSucceeds(confirmBatch(dbAs('carol'), 'carol', 'r1').commit());
});

test('cannot bump the counter without a confirmation, or edit other fields', async () => {
  await seedReport('r1');
  const db = dbAs('bob');
  await assertFails(updateDoc(doc(db, 'reports', 'r1'), { confirmCount: increment(1), lastConfirmedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(db, 'reports', 'r1'), { note: 'hacked' }));
  await assertFails(updateDoc(doc(dbAs('alice'), 'reports', 'r1'), { note: 'edited' }));
});

test('cannot confirm an expired report', async () => {
  await seedReport('old', { createdAt: Timestamp.fromMillis(Date.now() - 3 * 60 * 60 * 1000) });
  await assertFails(confirmBatch(dbAs('bob'), 'bob', 'old').commit());
});

test('"Gone" votes: once per user, not on own report, no mixing with "Still here"', async () => {
  await seedReport('r1');
  await assertSucceeds(voteBatch(dbAs('bob'), 'bob', 'r1', 'gone').commit());
  await assertFails(voteBatch(dbAs('bob'), 'bob', 'r1', 'gone').commit());   // twice
  await assertFails(voteBatch(dbAs('bob'), 'bob', 'r1', 'here').commit());   // switching vote
  await assertFails(voteBatch(dbAs('alice'), 'alice', 'r1', 'gone').commit()); // own report
  await assertFails(voteBatch(dbAs('carol'), 'carol', 'r1', 'gone', 'here').commit()); // says gone, bumps here
  await assertFails(voteBatch(dbAs('dave'), 'dave', 'r1', 'here', 'gone').commit());  // says here, bumps gone
  await assertSucceeds(voteBatch(dbAs('erin'), 'erin', 'r1', 'gone').commit());
});

test('"Gone" works on reports created before goneCount existed', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'reports', 'legacy'), {
      uid: 'alice', type: 'tickets', note: '', ...CAMPUS, createdAt: Timestamp.now(), confirmCount: 0,
    });
  });
  await assertSucceeds(voteBatch(dbAs('bob'), 'bob', 'legacy', 'gone').commit());
});

test('reports must start with goneCount 0', async () => {
  await assertFails(reportBatch(dbAs('alice'), 'alice', { goneCount: 5 }).batch.commit());
});

// ---------- owner fixes their report ----------
const edit = (db, id, data) => updateDoc(doc(db, 'reports', id), { ...data, editedAt: serverTimestamp() });

test('owner can fix type, note and move the pin a little within 10 minutes', async () => {
  await seedReport('r1', { createdAt: ago(3 * 60 * 1000) });
  await assertSucceeds(edit(dbAs('alice'), 'r1', { type: 'tickets', note: 'actually tickets' }));
  await assertSucceeds(edit(dbAs('alice'), 'r1', { lat: CAMPUS.lat + 0.001, lng: CAMPUS.lng + 0.001 })); // ~130 m
});

test('owner edit is refused when it is too late, too far, voted on, or not theirs', async () => {
  await seedReport('late', { createdAt: ago(11 * 60 * 1000) });
  await assertFails(edit(dbAs('alice'), 'late', { type: 'tickets' }));
  await seedReport('far', { createdAt: ago(60 * 1000) });
  await assertFails(edit(dbAs('alice'), 'far', { lat: CAMPUS.lat + 0.004 })); // ~450 m
  await seedReport('voted', { createdAt: ago(60 * 1000), confirmCount: 1 });
  await assertFails(edit(dbAs('alice'), 'voted', { type: 'tickets' }));
  await seedReport('mine', { createdAt: ago(60 * 1000) });
  await assertFails(edit(dbAs('bob'), 'mine', { type: 'clear' }));
  await assertFails(edit(dbAs('alice'), 'mine', { type: 'officer-name' }));
  await assertFails(edit(dbAs('alice'), 'mine', { note: 'go to www.spam.example' }));
  await assertFails(updateDoc(doc(dbAs('alice'), 'reports', 'mine'), { createdAt: serverTimestamp(), editedAt: serverTimestamp() }));
});

// ---------- deleting ----------
test('only the owner can delete a report', async () => {
  await seedReport('r1');
  await assertFails(deleteDoc(doc(dbAs('bob'), 'reports', 'r1')));
  await assertSucceeds(deleteDoc(doc(dbAs('alice'), 'reports', 'r1')));
});

// ---------- alert settings ----------
const sub = (o = {}) => ({ ...CAMPUS, geohash: 'srx5', radius: 500, tokens: ['t1'], updatedAt: serverTimestamp(), ...o });

test('subscribers docs are private and validated', async () => {
  await assertSucceeds(setDoc(doc(dbAs('alice'), 'subscribers', 'alice'), sub()));
  await assertFails(getDoc(doc(dbAs('bob'), 'subscribers', 'alice')));
  await assertFails(setDoc(doc(dbAs('bob'), 'subscribers', 'alice'), sub()));
  await assertFails(setDoc(doc(dbAs('alice'), 'subscribers', 'alice'), sub({ radius: 50 })));
  await assertFails(setDoc(doc(dbAs('alice'), 'subscribers', 'alice'), sub({ radius: 500.5 })));
  await assertFails(setDoc(doc(dbAs('alice'), 'subscribers', 'alice'), sub({ tokens: Array(11).fill('t') })));
  await assertSucceeds(getDoc(doc(dbAs('alice'), 'subscribers', 'alice')));
});

test('unknown collections are closed', async () => {
  await assertFails(setDoc(doc(dbAs('alice'), 'users', 'alice'), { name: 'x' }));
});
