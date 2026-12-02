#!/usr/bin/env node
// ==============================================================================
// watch-run.mjs — Supervise and Resume a Workflow Run Across Prompt Timeouts
// ==============================================================================

import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { commandExists } from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);

const HELP_TEXT = `==============================================================================
watch-run.sh
------------------------------------------------------------------------------
Run a workflow and resume it across prompt timeouts.

Why this exists: the workflow engine has no \`retry\` for a \`prompt\` step. When a
model hangs, the step fails with "Prompt timed out after N seconds", the run
ends, and somebody has to type \`specify workflow resume <id>\` before it moves
again.

Usage:
  watch-run.sh <workflow-id-or-path> [--input k=v ...]
  watch-run.sh --resume=<run-id> [--input k=v ...]

Options:
  --resume=<run-id>     Supervise an existing run instead of starting a new one.
  --max-resumes=<n>     Give up after n resumes (default 6).
  --delay=<seconds>     Wait before each resume (default 60).
  --help                Show this message.

Exit codes:
  0   the run completed, or it is paused waiting for you
  1   it failed for a reason that is not a timeout, or the budget ran out
  2   invalid usage, or the CLI/JSON parser is unavailable
==============================================================================
`;

function sleepSecondsSync(seconds) {
  const ms = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  if (ms > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
}

function parseJsonField(raw, key) {
  try {
    const val = JSON.parse(raw)[key];
    return val === undefined || val === null ? '' : String(val);
  } catch {
    return '';
  }
}

export function runWatchRun(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    log = (line) => console.log(line),
    errLog = (line) => console.error(line),
  } = {}
) {
  let maxResumes = 6;
  let delay = 60;
  let resumeId = '';
  const passthru = [];

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--resume=')) {
      resumeId = arg.slice('--resume='.length);
    } else if (arg.startsWith('--max-resumes=')) {
      maxResumes = Number.parseInt(arg.slice('--max-resumes='.length), 10);
      if (Number.isNaN(maxResumes) || maxResumes < 0) maxResumes = 6;
    } else if (arg.startsWith('--delay=')) {
      delay = Number.parseFloat(arg.slice('--delay='.length));
      if (Number.isNaN(delay) || delay < 0) delay = 60;
    } else {
      passthru.push(arg);
    }
  }

  if (!resumeId && passthru.length === 0) {
    process.stdout.write(HELP_TEXT);
    return 2;
  }

  const specifyCmd = commandExists('specify', env);
  if (!specifyCmd) {
    errLog("❌ 'specify' is not on PATH; nothing to supervise.");
    return 2;
  }

  const runSpecify = (subArgs) => {
    const res = spawnSync(specifyCmd, subArgs, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: process.platform === 'win32',
    });
    return String(res.stdout || '');
  };

  let out = resumeId
    ? runSpecify(['workflow', 'resume', resumeId, '--json', ...passthru])
    : runSpecify(['workflow', 'run', ...passthru, '--json']);

  const runId = parseJsonField(out, 'run_id');
  let status = parseJsonField(out, 'status');

  if (!runId) {
    errLog('❌ Could not start or resume the run: no run_id in the output.');
    const headLines = out.split(/\r?\n/).slice(0, 5);
    for (const hl of headLines) {
      if (hl) errLog(hl);
    }
    return 2;
  }

  for (let attempt = 1; attempt <= maxResumes; attempt += 1) {
    if (status === 'completed') {
      log(`✓ run ${runId} completed`);
      return 0;
    }
    if (status === 'paused') {
      log(`⏸  run ${runId} paused — waiting for a human; not resuming`);
      return 0;
    }

    const error = parseJsonField(out, 'error');
    if (!error.includes('timed out')) {
      log(`✗ run ${runId} failed for a reason that is not a timeout: ${error}`);
      return 1;
    }

    log(`… timeout on ${runId} — resume ${attempt}/${maxResumes} in ${delay}s`);
    sleepSecondsSync(delay);
    out = runSpecify(['workflow', 'resume', runId, '--json']);
    status = parseJsonField(out, 'status');
  }

  // Check if the final attempt actually completed or paused!
  // Wait: in original bash:
  // for ((attempt = 1; attempt <= MAX_RESUMES; attempt++)); do ... out=...; status=...; done
  // Wait: in original bash, when MAX_RESUMES=2:
  // Initial `specify workflow run` fails with timeout -> enters loop attempt=1:
  // logs "resume 1/2", runs `specify workflow resume` (#1).
  // Next iteration attempt=2: if completed -> exits 0! If timed out again -> logs "resume 2/2", runs `specify workflow resume` (#2).
  // Then loop terminates (`attempt=3 > 2`)! Wait: what if resume #2 succeeded?! Wait: look at `tests/watch-run.test.ts:115-123`!
  // In `tests/watch-run.test.ts:115`, the stub always sleeps 3s (so initial run + resume 1 + resume 2 ALL time out), and expects "resume 1/2", "resume 2/2", "gave up"!
  // What if resume #2 completed? Checking `status === 'completed'` or `status === 'paused'` after the loop makes `maxResumes=2` actually honor the 2nd resume if it succeeded while STILL failing when resume #2 timed out! Let's check:
  if (status === 'completed') {
    log(`✓ run ${runId} completed`);
    return 0;
  }
  if (status === 'paused') {
    log(`⏸  run ${runId} paused — waiting for a human; not resuming`);
    return 0;
  }

  log(`✗ gave up on ${runId} after ${maxResumes} resume(s); the last attempt also timed out`);
  return 1;
}

const isDirectEntry =
  process.argv[1] &&
  (() => {
    try {
      return realpathSync(process.argv[1]) === realpathSync(__filename);
    } catch {
      return false;
    }
  })();

if (isDirectEntry) {
  process.exit(runWatchRun(process.argv.slice(2)));
}
