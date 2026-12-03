#!/usr/bin/env node
// ==============================================================================
// check-tasks-complete.mjs — Deterministic Task Completion Gate
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveActiveFeatureDir,
  writeEvidenceWithHistory,
  emitTelemetry,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

const HELP_TEXT = `Usage: check-tasks-complete.sh [options]

Fails when specs/<feature>/tasks.md still contains unchecked tasks.

Options:
  --help                 Show this help message
  --feature-dir=<path>   Feature directory (default: newest under specs/)
  --tasks=<path>         Direct path to tasks.md
  --evidence-dir=<path>  Directory to write machine evidence JSON
  --allow-incomplete     Do not fail on unchecked tasks (human-approved override)
  --allow-missing        Do not fail when tasks.md does not exist
  --quiet                Only print the final verdict

Exit Codes:
  0                      Every task is checked (or an explicit override was passed)
  1                      Unchecked tasks remain, or tasks.md is missing
  2                      Invalid configuration or unreadable files
`;

export function runCheckTasksComplete(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let featureDir = '';
  let tasksFile = '';
  let evidenceDir = '';
  let allowIncomplete = false;
  let allowMissing = false;
  let quiet = false;

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--tasks=')) tasksFile = arg.slice('--tasks='.length);
    else if (arg.startsWith('--evidence-dir=')) evidenceDir = arg.slice('--evidence-dir='.length);
    else if (arg === '--allow-incomplete') allowIncomplete = true;
    else if (arg === '--allow-missing') allowMissing = true;
    else if (arg === '--quiet') quiet = true;
  }

  if (!allowIncomplete && env.SPECIFY_ALLOW_INCOMPLETE_TASKS === 'true') {
    allowIncomplete = true;
  }

  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));

  if (!featureDir && !tasksFile) {
    try {
      featureDir = resolveActiveFeatureDir(cwd, '', env);
    } catch (err) {
      if (err && err.code === 'AMBIGUOUS_FEATURE_DIR') {
        console.error(err.message);
        return 2;
      }
      throw err;
    }
  }
  if (!tasksFile && featureDir) {
    tasksFile = `${featureDir}/tasks.md`;
  }
  if (!evidenceDir && featureDir) {
    const absFeat = resolveCwd(featureDir);
    if (fs.existsSync(absFeat) && fs.statSync(absFeat).isDirectory()) {
      evidenceDir = `${featureDir}/evidence`;
    }
  }

  const startTimeMs = Date.now();

  const emitGateTelemetry = (status, code, details = '') => {
    const durMs = Math.max(0, Date.now() - startTimeMs);
    const args = [
      '--gate=check-tasks-complete',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (details) args.push(`--details=${details}`);
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/tasks.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const writeEvidence = (status, total, completed, pending, reason = '') => {
    if (!evidenceDir) return;
    const outPath = resolveCwd(path.join(evidenceDir, 'tasks.json'));
    writeEvidenceWithHistory(
      outPath,
      {
        gate: 'check-tasks-complete',
        status,
        ...(reason ? { reason } : {}),
        ...(tasksFile ? { tasks_file: tasksFile } : {}),
        ...(featureDir ? { feature_dir: featureDir } : {}),
        tasks_total: Number(total) || 0,
        tasks_completed: Number(completed) || 0,
        tasks_pending: Number(pending) || 0,
        evidence_type: 'task_completion',
      },
      ['timestamp', 'previous_status']
    );
  };

  const absTasksFile = tasksFile ? resolveCwd(tasksFile) : '';
  if (absTasksFile && fs.existsSync(absTasksFile) && fs.statSync(absTasksFile).isFile()) {
    const rawLines = fs.readFileSync(absTasksFile, 'utf8').split(/\r?\n/);
    let total = 0;
    let completed = 0;
    let pendingTagged = 0;
    const uncheckedPreview = [];

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (/^\s*[-*]\s+\[[ xX]\]\s/.test(line)) {
        total++;
        if (/^\s*[-*]\s+\[[xX]\]\s/.test(line)) {
          completed++;
        } else if (/^\s*[-*]\s+\[ \]\s.*\[verify:[A-Za-z0-9_-]+\]/.test(line)) {
          pendingTagged++;
        }
      }
      if (/^\s*[-*]\s+\[ \]/.test(line) && uncheckedPreview.length < 10) {
        uncheckedPreview.push(`   ${i + 1}:${line}`);
      }
    }

    const pending = Math.max(0, total - completed);
    const pendingUntagged = Math.max(0, pending - pendingTagged);

    if (!quiet) {
      log('======================================================================');
      log('[TASKS GATE] Task completion audit');
      log('======================================================================');
      log(`   File      : ${tasksFile}`);
      log(`   Total     : ${total}`);
      log(`   Completed : ${completed}`);
      log(
        `   Pending   : ${pending} (implementation: ${pendingUntagged}, gate-derived: ${pendingTagged})`
      );
    }

    if (total === 0 && !quiet) {
      log('');
      log('⚠️  [TASKS GATE WARNING]: tasks.md declares no checklist items.');
    }

    if (pending > 0) {
      if (allowIncomplete) {
        if (!quiet) {
          log('');
          log(
            `⚠️  [TASKS GATE]: ${pending} unchecked task(s) allowed by --allow-incomplete (evidence: skipped).`
          );
        }
        writeEvidence('skipped', total, completed, pending, 'allowed_incomplete');
        emitGateTelemetry(
          'skipped',
          0,
          JSON.stringify({ tasks_pending: pending, tasks_total: total })
        );
        return 0;
      }

      log('');
      log(`❌ [TASKS GATE FAILED]: ${pending} of ${total} task(s) are still unchecked in '${tasksFile}'.`);
      log('   Declaring the feature complete with a partial implementation is not allowed.');
      for (const item of uncheckedPreview) log(item);
      log('   Finish the tasks, or get explicit human approval and pass --allow-incomplete.');
      if (pendingTagged > 0) {
        log(`   ${pendingTagged} of them are [verify:*] tasks: the gate each one names is RED.`);
        log('   Do not tick them by hand — run reconcile-task-ledger.sh (the workflow does)');
        log("   and fix the gate. The checkbox is derived from that gate's evidence.");
      }
      if (pendingUntagged > 0) {
        if (pendingUntagged === 1) {
          log('   1 is an implementation task. Ticking is legal only on a green');
        } else {
          log(`   ${pendingUntagged} are implementation tasks. Ticking is legal only on a green`);
        }
        log("   'check-quality-gate.sh' (--scope makes that reachable mid-feature).");
      }
      writeEvidence('failed', total, completed, pending, 'unchecked_tasks');
      emitGateTelemetry(
        'failed',
        1,
        JSON.stringify({ tasks_pending: pending, tasks_total: total })
      );
      return 1;
    }

    if (!quiet) {
      log('');
      log(`✅ [TASKS GATE PASSED]: all ${total} task(s) are checked.`);
    }
    writeEvidence('passed', total, completed, pending, '');
    emitGateTelemetry('passed', 0, JSON.stringify({ tasks_pending: 0, tasks_total: total }));
    return 0;
  }

  if (allowMissing) {
    if (!quiet) {
      log(
        `⚠️  [TASKS GATE]: no tasks.md found (${tasksFile || 'none'}); allowed by --allow-missing (evidence: skipped).`
      );
    }
    writeEvidence('skipped', 0, 0, 0, 'allowed_missing');
    emitGateTelemetry('skipped', 0, '{"reason":"allowed_missing"}');
    return 0;
  }

  log(`❌ [TASKS GATE FAILED]: no tasks.md found (${tasksFile || 'none'}).`);
  log('   Completion cannot be proven without a task ledger.');
  log("   Generate tasks with 'speckit.tasks', or pass --allow-missing with human approval.");
  writeEvidence('failed', 0, 0, 0, 'missing_tasks');
  emitGateTelemetry('failed', 1, '{"reason":"missing_tasks"}');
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
  process.exit(runCheckTasksComplete(process.argv.slice(2)));
}
