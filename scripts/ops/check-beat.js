#!/usr/bin/env node
// F-162. The hourly ops check's own heartbeat: one write to pw_status/check at the end of every run
// (pitwall-check.sh calls it from its exit trap). The off-box alarm in Cloud Functions
// (functions/src/ops/offBoxAlarm.ts) reads it and tells the owner when it goes quiet, which is the
// one failure the check cannot report for itself: the box it runs on being down.
//
// The check itself stays read-only (pitwall-check.js); this is a separate, single, fixed write.
// It also records whether the worker's systemd unit is disabled, so a worker the owner parked for
// the off-season (F-193) is not reported as gone.
//
//   SA_KEY=… node scripts/ops/check-beat.js <exit code of the check>
'use strict';
const { loadCredential } = require('./alert-push');

const EXPECTED_PROJECT = 'f1-app-18077';
const WRITE_TIMEOUT_MS = 20000;
const UNIT_STATES = ['enabled', 'disabled', 'static', 'masked', 'not-found'];

/** The document written: nothing in it but times, an exit code and a systemd word. */
function beatDoc(code, unitState, nowMs) {
  const n = Number(code);
  return {
    lastRunAt: nowMs,
    exit: Number.isInteger(n) && n >= 0 && n <= 255 ? n : null,
    workerUnit: UNIT_STATES.includes(unitState) ? unitState : null,
  };
}

// As pitwall-check.js reads it: 'disabled' means parked on purpose; anything else counts as running.
function workerUnitState(env = process.env, spawn = require('child_process').spawnSync) {
  const unit = env.PW_WORKER_UNIT || 'pitwall-worker';
  if (!/^[A-Za-z0-9][A-Za-z0-9@._-]*$/.test(unit)) return null;
  const r = spawn('systemctl', ['is-enabled', unit], { encoding: 'utf8', timeout: 10000 });
  return String((r && r.stdout) || '').trim() || null;
}

async function main() {
  const path = require('path');
  const cred = loadCredential(process.env.SA_KEY);
  const admin = require(require.resolve('firebase-admin', { paths: [process.env.PW_ADMIN_MODULES || path.join(__dirname, '../../functions/node_modules')] }));
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  const doc = beatDoc(process.argv[2], workerUnitState(), Date.now());
  let timer;
  try {
    await Promise.race([
      admin.firestore().collection('pw_status').doc('check').set(doc),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${WRITE_TIMEOUT_MS / 1000} s`)), WRITE_TIMEOUT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

if (require.main === module) {
  main().then(() => process.exit(0), (e) => { console.error(`check-beat: ${e && e.message ? e.message : e}`); process.exit(1); });
}

module.exports = { beatDoc, workerUnitState, UNIT_STATES };
