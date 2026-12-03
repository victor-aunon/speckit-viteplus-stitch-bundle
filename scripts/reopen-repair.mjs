#!/usr/bin/env node
// ==============================================================================
// reopen-repair.mjs — Reopen a Completed/Failed Run at the Repair Loop
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveActiveFeatureDir } from './gate-shared.mjs';
import { runReconcileTaskLedger } from './reconcile-task-ledger.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

const HELP_TEXT = `Usage: reopen-repair.sh [options]

Reopens a COMPLETED or FAILED run at the repair loop so an agent can fix a gate
that is red. It reconciles the task ledger, moves any previous verdict aside, and
rewinds the run state to \`repair_gates\`. It never edits evidence values.

Options:
  --run=<id>            Run id (default: the newest under .specify/workflows/runs)
  --feature-dir=<path>  Feature directory (default: newest under specs/)
  --step=<id>           Top-level step to rewind to (default: repair_gates)
  --dry-run             Print the plan; change nothing
  --help                Show this message

What it refuses:
  - a run that is still \`running\` (a live run is not yours to rewind);
  - a run with no red gate evidence (there is nothing to repair);
  - a workflow whose target step cannot be found.

After it succeeds:
  bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human
  specify workflow resume <run-id>

Exit codes: 0 reopened; 1 refused; 2 usage error.
`;

const EVIDENCE_GATES = [
  'quality-gate',
  'contracts',
  'stitch-design',
  'tasks',
  'runtime-entrypoint',
  'bundle-budget',
  'verification-verdict',
];

function formatCompactTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function runReopenRepair(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
    errLog = (line) => console.error(line),
  } = {}
) {
  let runId = '';
  let featureDir = '';
  let dryRun = false;
  let targetStep = 'repair_gates';

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--run=')) runId = arg.slice('--run='.length);
    else if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--step=')) targetStep = arg.slice('--step='.length);
    else if (arg === '--dry-run') dryRun = true;
    else {
      errLog(`Unknown option: ${arg}`);
      errLog(HELP_TEXT.trimEnd());
      return 2;
    }
  }

  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));
  const runsRoot = path.join(cwd, '.specify/workflows/runs');
  if (!fs.existsSync(runsRoot) || !fs.statSync(runsRoot).isDirectory()) {
    errLog(`❌ [REOPEN] No .specify/workflows/runs in ${cwd}.`);
    return 2;
  }

  if (!runId) {
    const entries = fs
      .readdirSync(runsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({
        name: e.name,
        mtimeMs: fs.statSync(path.join(runsRoot, e.name)).mtimeMs,
      }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    if (entries.length > 0) runId = entries[0].name;
  }

  if (!runId) {
    errLog('❌ [REOPEN] No workflow run found.');
    return 2;
  }

  const runDirRel = `.specify/workflows/runs/${runId}`;
  const stateFileRel = `${runDirRel}/state.json`;
  const workflowFileRel = `${runDirRel}/workflow.yml`;
  const absStateFile = resolveCwd(stateFileRel);
  const absWorkflowFile = resolveCwd(workflowFileRel);

  if (!fs.existsSync(absStateFile)) {
    errLog(`❌ [REOPEN] Missing ${stateFileRel}.`);
    return 2;
  }
  if (!fs.existsSync(absWorkflowFile)) {
    errLog(`❌ [REOPEN] Missing ${workflowFileRel}.`);
    return 2;
  }

  if (!featureDir) {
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

  log('======================================================================');
  log(`[REOPEN] Run ${runId}`);
  log('======================================================================');

  // 1. Status guard
  let stateObj;
  try {
    stateObj = JSON.parse(fs.readFileSync(absStateFile, 'utf8'));
  } catch {
    stateObj = null;
  }
  const status = stateObj && stateObj.status ? String(stateObj.status) : '';
  if (!status) {
    errLog(`❌ [REOPEN] Could not read 'status' from ${stateFileRel}.`);
    return 2;
  }
  log(`  status: ${status}`);
  if (status === 'running') {
    errLog('❌ [REOPEN] The run is still running. Wait for it to finish (or stop it) first.');
    errLog('   Rewinding a live run would race the engine on the same state file.');
    return 1;
  }

  // 2. Check red gates
  const evidenceDirRel = featureDir ? `${featureDir}/evidence` : '';
  const absEvidenceDir = evidenceDirRel ? resolveCwd(evidenceDirRel) : '';
  const redGates = [];

  if (absEvidenceDir && fs.existsSync(absEvidenceDir) && fs.statSync(absEvidenceDir).isDirectory()) {
    for (const gateFile of EVIDENCE_GATES) {
      const p = path.join(absEvidenceDir, `${gateFile}.json`);
      if (!fs.existsSync(p)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        const gateStatus = String(parsed?.status ?? '');
        if (gateStatus === 'failed' || gateStatus === 'reject') {
          redGates.push(`${gateFile}: ${gateStatus}`);
        }
      } catch {
        // ignore unreadable evidence file
      }
    }
  }

  if (redGates.length === 0) {
    log(
      `✅ [REOPEN] Nothing to repair: every gate in ${evidenceDirRel || '<no evidence dir>'} is green.`
    );
    log("   A completed run with green evidence is done. If you want to re-audit anyway,");
    log("   delete or move the verdict and resume from 'verify' deliberately.");
    return 1;
  }
  log('  red gates:');
  for (const rg of redGates) log(`    - ${rg}`);

  // 3. Locate top-level step in workflow.yml
  const wfLines = fs.readFileSync(absWorkflowFile, 'utf8').split(/\r?\n/);
  let topIndent = '';
  let seenSteps = false;
  for (const line of wfLines) {
    if (line.startsWith('steps:')) {
      seenSteps = true;
      continue;
    }
    if (seenSteps) {
      const markerIdx = line.indexOf('- id: ');
      if (markerIdx !== -1) {
        topIndent = line.slice(0, markerIdx);
        break;
      }
    }
  }

  let targetIndex = -1;
  let idx = 0;
  const stepPrefix = `${topIndent}- id: `;
  for (const line of wfLines) {
    if (line.startsWith(stepPrefix)) {
      const stepId = line.slice(stepPrefix.length).trim();
      if (stepId === targetStep) {
        targetIndex = idx;
        break;
      }
      idx += 1;
    }
  }

  if (targetIndex < 0) {
    errLog(`❌ [REOPEN] Step '${targetStep}' is not a top-level step of ${workflowFileRel}.`);
    errLog('   Pass --step=<id> with one of the ids in that file.');
    return 1;
  }
  log(`  rewind to: [${targetIndex}] ${targetStep}`);

  if (dryRun) {
    log('');
    log('ℹ️  [REOPEN] Dry run: would reconcile the ledger, move the verdict aside,');
    log(`    and set status=failed current_step_index=${targetIndex}.`);
    return 0;
  }

  // 4. Reconcile task ledger
  const reconcileSh = path.join(scriptDir, 'reconcile-task-ledger.sh');
  const absTasksMd = featureDir ? resolveCwd(`${featureDir}/tasks.md`) : '';
  if (fs.existsSync(reconcileSh) && featureDir && fs.existsSync(absTasksMd)) {
    log('');
    log('--- reconciling the task ledger (derived ticks only) ---');
    try {
      runReconcileTaskLedger([`--feature-dir=${featureDir}`], {
        cwd,
        env,
        log: (l) => log(`    ${l}`),
        errLog: (l) => log(`    ${l}`),
      });
    } catch {
      // ignore reconciliation non-fatal errors here
    }
  }

  // 5. Move stale verdict & report aside
  const ts = formatCompactTimestamp();
  if (absEvidenceDir) {
    const absVerdict = path.join(absEvidenceDir, 'verification.json');
    if (fs.existsSync(absVerdict)) {
      fs.renameSync(absVerdict, `${absVerdict}.stale-${ts}`);
      log('');
      log(`  moved aside: ${evidenceDirRel}/verification.json -> .stale-${ts}`);
    }
  }
  if (featureDir) {
    const absReport = resolveCwd(`${featureDir}/VERIFICATION_REPORT.md`);
    if (fs.existsSync(absReport)) {
      fs.renameSync(absReport, `${absReport}.stale-${ts}`);
      log(`  moved aside: ${featureDir}/VERIFICATION_REPORT.md -> .stale-${ts}`);
    }
  }

  // 6. Backup and rewind state.json
  fs.copyFileSync(absStateFile, `${absStateFile}.bak-${ts}`);
  stateObj.status = 'failed';
  stateObj.error = null;
  stateObj.current_step_index = targetIndex;
  stateObj.current_step_id = targetStep;
  fs.writeFileSync(absStateFile, `${JSON.stringify(stateObj, null, 2)}\n`, 'utf8');

  log(`  state rewound: status=failed, current_step_index=${targetIndex} (${targetStep})`);
  log(`  backup: ${stateFileRel}.bak-${ts}`);
  log('');
  log(`✅ [REOPEN] Run ${runId} is open at '${targetStep}'.`);
  log('   Next:');
  log('     bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human');
  log(`     specify workflow resume ${runId}`);
  return 0;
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
  process.exit(runReopenRepair(process.argv.slice(2)));
}
