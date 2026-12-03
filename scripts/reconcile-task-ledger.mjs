#!/usr/bin/env node
// ==============================================================================
// reconcile-task-ledger.mjs — Derive [verify:<gate>] Checkboxes from Evidence
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveActiveFeatureDir } from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);

const HELP_TEXT = `Usage: reconcile-task-ledger.sh [options]

Ticks (or un-ticks) every \`tasks.md\` checkbox carrying a \`[verify:<gate>]\` tag,
based on the evidence that gate wrote. Untagged tasks are never modified.

Tag vocabulary (each maps to an evidence file under <feature>/evidence/):
  [verify:quality]     quality-gate.json
  [verify:contracts]   contracts.json
  [verify:design]      stitch-design.json
  [verify:bundle]      bundle-budget.json
  [verify:runtime]     runtime-entrypoint.json

A tagged task is checked when its gate reports status "passed", and unchecked
otherwise. The ledger therefore cannot disagree with the gates.

Options:
  --help                 Show this help message
  --feature-dir=<path>   Feature directory (default: newest under specs/)
  --tasks=<path>         Direct path to tasks.md
  --evidence-dir=<path>  Directory holding the gate evidence JSON
  --dry-run              Report what would change without writing tasks.md
  --quiet                Only print the final verdict

Exit Codes:
  0   Reconciled (or nothing to reconcile)
  1   A tagged gate is not green; the affected tasks are left unchecked
  2   Configuration error: unknown tag, missing node, unreadable tasks.md
`;

const GATE_EVIDENCE = {
  quality: 'quality-gate.json',
  contracts: 'contracts.json',
  design: 'stitch-design.json',
  bundle: 'bundle-budget.json',
  runtime: 'runtime-entrypoint.json',
};

export function runReconcileTaskLedger(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    log = (line) => console.log(line),
    errLog = (line) => console.error(line),
  } = {}
) {
  let featureDir = '';
  let tasksFile = '';
  let evidenceDir = '';
  let dryRun = false;
  let quiet = false;

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--tasks=')) tasksFile = arg.slice('--tasks='.length);
    else if (arg.startsWith('--evidence-dir=')) evidenceDir = arg.slice('--evidence-dir='.length);
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--quiet') quiet = true;
    else {
      errLog(`Unknown option: ${arg}`);
      return 2;
    }
  }

  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));

  if (!featureDir && !tasksFile) {
    try {
      featureDir = resolveActiveFeatureDir(cwd, '', env);
    } catch (err) {
      if (err && err.code === 'AMBIGUOUS_FEATURE_DIR') {
        errLog(err.message);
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

  const absTasksFile = tasksFile ? resolveCwd(tasksFile) : '';
  if (!absTasksFile || !fs.existsSync(absTasksFile) || !fs.statSync(absTasksFile).isFile()) {
    if (!quiet) {
      log(`ℹ️  [TASK LEDGER]: no tasks.md found (${tasksFile || 'none'}); nothing to reconcile.`);
      log('   The completion gate owns that failure, not this script.');
    }
    return 0;
  }

  const absEvidenceDir = evidenceDir ? resolveCwd(evidenceDir) : '';
  const source = fs.readFileSync(absTasksFile, 'utf8');
  const lines = source.split('\n');
  const TAG = /\[verify:([A-Za-z0-9_-]+)\]/;
  const CHECKBOX = /^(\s*[-*]\s+\[)([ xX])(\]\s.*)$/;

  const results = [];
  const seen = new Set();
  const unknownTags = [];
  let changed = 0;

  const gateState = (gate) => {
    const file = GATE_EVIDENCE[gate];
    if (!file) return { known: false };
    const full = absEvidenceDir ? path.join(absEvidenceDir, file) : '';
    if (!full || !fs.existsSync(full)) {
      return { known: true, passed: false, reason: `no evidence (${file})` };
    }
    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch {
      return { known: true, passed: false, reason: `${file} is not valid JSON` };
    }
    const passed = Boolean(payload && payload.status === 'passed');
    return {
      known: true,
      passed,
      reason: payload && payload.status ? `${file}: ${payload.status}` : `${file}: no status`,
    };
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const checkbox = CHECKBOX.exec(line);
    if (!checkbox) continue;
    const tag = TAG.exec(line);
    if (!tag) continue;

    const gate = tag[1];
    const state = gateState(gate);
    if (!state.known) {
      unknownTags.push(gate);
      continue;
    }
    seen.add(gate);

    const desired = state.passed ? 'x' : ' ';
    const current = checkbox[2];
    if ((current === 'x' || current === 'X') === (desired === 'x')) {
      results.push({
        line: index + 1,
        gate,
        ticked: state.passed,
        action: 'unchanged',
        reason: state.reason,
      });
      continue;
    }

    if (!dryRun) {
      lines[index] = checkbox[1] + desired + checkbox[3];
    }
    changed += 1;
    results.push({
      line: index + 1,
      gate,
      ticked: state.passed,
      action: state.passed ? 'ticked' : 'unticked',
      reason: state.reason,
    });
  }

  if (unknownTags.length > 0) {
    const errorMsg = `unknown [verify:*] tag(s): ${[...new Set(unknownTags)].join(', ')}`;
    if (!quiet) {
      log(`❌ [TASK LEDGER] ${errorMsg}`);
      log(`   Known gates: ${Object.keys(GATE_EVIDENCE).join(', ')}`);
    }
    errLog('');
    errLog(
      '❌ [TASK LEDGER] Could not reconcile: a [verify:*] tag names a gate this bundle does not define.'
    );
    errLog('   A typo here would silently disable the check while looking like coverage,');
    errLog('   so it is a hard error. Valid tags: quality, contracts, design, bundle, runtime.');
    return 2;
  }

  if (!dryRun && changed > 0) {
    fs.writeFileSync(absTasksFile, lines.join('\n'), 'utf8');
  }

  const failing = results.filter((entry) => !entry.ticked);
  const report = {
    status: failing.length > 0 ? 'incomplete' : 'reconciled',
    dry_run: dryRun,
    changed,
    gates: [...seen],
    results,
  };

  if (!quiet) {
    log(
      `[TASK LEDGER] ${report.dry_run ? '(dry-run) ' : ''}tagged tasks: ${report.results.length}, changed: ${report.changed}`
    );
    for (const entry of report.results) {
      const mark = entry.ticked ? '✓' : '✗';
      log(`   ${mark} line ${entry.line} [verify:${entry.gate}] ${entry.action} — ${entry.reason}`);
    }
    if (report.results.length === 0) {
      log("   No [verify:*] tasks declared; every task is the agent's responsibility.");
    }
  }

  if (absEvidenceDir && !dryRun) {
    try {
      fs.mkdirSync(absEvidenceDir, { recursive: true });
      fs.writeFileSync(
        path.join(absEvidenceDir, 'task-ledger.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8'
      );
    } catch {
      // best-effort evidence write
    }
  }

  return failing.length > 0 ? 1 : 0;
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
  process.exit(runReconcileTaskLedger(process.argv.slice(2)));
}
