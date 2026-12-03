#!/usr/bin/env node
// ==============================================================================
// mark-task-done.mjs — Verified Implementation Task Checkbox Writer
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveActiveFeatureDir, commandExists } from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);

const HELP_TEXT = `Usage: mark-task-done.sh --id=<TASK_ID>[,<TASK_ID>...] [options]

Ticks an implementation task in tasks.md after verifying that the quality gate
passed AND that the pass postdates the code it is supposed to cover.

Why the staleness check exists: a green gate from before your last edit proves
nothing about your last edit. Re-run the gate, then mark the task.

Options:
  --help                 Show this help message
  --id=<T001[,T002]>     Task id(s) to mark (required)
  --feature-dir=<path>   Feature directory (default: newest under specs/)
  --tasks=<path>         Direct path to tasks.md
  --evidence-dir=<path>  Directory holding quality-gate.json
  --source-roots=<a,b>   Directories checked for staleness
                         (default: whichever of src,tests,app,pages,lib,components exist)
  --dry-run              Report what would happen without writing anything
  --quiet                Only print the final verdict

Refuses to touch a \`[verify:<gate>]\` task: those are derived from gate evidence by
reconcile-task-ledger.sh, and editing one by hand makes the ledger disagree with
the gate it mirrors.

Exit Codes:
  0   Task marked (or already marked)
  1   Precondition not met: gate red, gate missing, or the pass is stale
  2   Configuration error: unknown/ambiguous/duplicate id, verify-tagged task
`;

const DERIVED_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'test-results',
  'playwright-report',
  '__snapshots__',
]);

function findNewerSourceFiles(cwd, roots, evidenceMtimeMs, env) {
  const candidates = [];

  const walk = (absDir, relPrefix) => {
    if (!fs.existsSync(absDir)) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (DERIVED_DIR_NAMES.has(entry.name)) continue;
      const absFull = path.join(absDir, entry.name);
      const relFull = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(absFull, relFull);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(absFull);
          if (st.mtimeMs > evidenceMtimeMs) {
            candidates.push(relFull);
          }
        } catch {
          // ignore unreadable entry
        }
      }
    }
  };

  for (const root of roots) {
    const absRoot = path.isAbsolute(root) ? root : path.join(cwd, root);
    const relRoot = path.isAbsolute(root) ? path.relative(cwd, root).replace(/\\/g, '/') : root;
    walk(absRoot, relRoot);
  }

  if (candidates.length === 0) return [];

  if (commandExists('git', env)) {
    const inWorkTree = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd,
      env,
      stdio: 'ignore',
    });
    if (inWorkTree.status === 0) {
      const checkIgnore = spawnSync('git', ['check-ignore', '--stdin'], {
        cwd,
        env,
        input: `${candidates.join('\n')}\n`,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const ignored = new Set(
        String(checkIgnore.stdout || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      );
      return candidates.filter((c) => !ignored.has(c));
    }
  }

  return candidates;
}

export function runMarkTaskDone(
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
  let taskIds = '';
  let sourceRoots = '';
  let dryRun = false;
  let quiet = false;

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--id=')) taskIds = arg.slice('--id='.length);
    else if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--tasks=')) tasksFile = arg.slice('--tasks='.length);
    else if (arg.startsWith('--evidence-dir=')) evidenceDir = arg.slice('--evidence-dir='.length);
    else if (arg.startsWith('--source-roots=')) sourceRoots = arg.slice('--source-roots='.length);
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--quiet') quiet = true;
    else {
      errLog(`Unknown option: ${arg}`);
      return 2;
    }
  }

  if (!taskIds) {
    errLog('❌ [MARK TASK] --id=<TASK_ID> is required.');
    errLog("   Run 'mark-task-done.sh --help' for usage.");
    return 2;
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
    errLog(`❌ [MARK TASK] no tasks.md found (${tasksFile || 'none'}).`);
    return 2;
  }

  let roots = sourceRoots
    ? sourceRoots
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
    : [];
  if (roots.length === 0) {
    for (const candidate of ['src', 'tests', 'app', 'pages', 'lib', 'components']) {
      const absCand = resolveCwd(candidate);
      if (fs.existsSync(absCand) && fs.statSync(absCand).isDirectory()) {
        roots.push(candidate);
      }
    }
  }

  const evidenceFileRel = `${evidenceDir || ''}/quality-gate.json`;
  const absEvidenceFile = evidenceDir ? resolveCwd(evidenceFileRel) : '';
  let gateTimestamp = '';
  let evidenceMtimeMs = 0;

  if (absEvidenceFile && fs.existsSync(absEvidenceFile) && fs.statSync(absEvidenceFile).isFile()) {
    try {
      const payload = JSON.parse(fs.readFileSync(absEvidenceFile, 'utf8'));
      if (payload && payload.status === 'passed') {
        gateTimestamp = String(payload.timestamp || 'pass');
        evidenceMtimeMs = fs.statSync(absEvidenceFile).mtimeMs;
      }
    } catch {
      gateTimestamp = '';
    }
  }

  if (!gateTimestamp) {
    errLog('❌ [MARK TASK] Cannot mark a task without a passing quality gate.');
    errLog(
      `   Expected '${evidenceDir ? evidenceFileRel : '<feature>/evidence/quality-gate.json'}' with status: "passed".`
    );
    errLog('   Run: bash .specify/scripts/bash/check-quality-gate.sh');
    errLog('   (add --scope=<your slice> when the run declares one: it narrows the');
    errLog('    regression suite to that slice, which is what makes a mid-feature pass');
    errLog('    reachable at all.)');
    return 1;
  }

  if (roots.length === 0) {
    errLog('⚠️  [MARK TASK] No source roots found (src, tests, app, pages, lib, components):');
    errLog(
      '   the staleness check could not run, so this tick is NOT proven to postdate the code.'
    );
    errLog('   Pass --source-roots=<dir,...> to check the directories this project actually uses.');
  }

  const staleFiles = roots.length > 0 ? findNewerSourceFiles(cwd, roots, evidenceMtimeMs, env) : [];
  if (staleFiles.length > 0) {
    errLog('❌ [MARK TASK] The passing gate is STALE: source files changed after it ran.');
    errLog('   A green gate from before your last edit does not cover your last edit.');
    for (const stale of staleFiles.slice(0, 10)) {
      errLog(`   - ${stale}`);
    }
    errLog('   Re-run: bash .specify/scripts/bash/check-quality-gate.sh');
    return 1;
  }

  const ids = taskIds
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const lines = fs.readFileSync(absTasksFile, 'utf8').split('\n');
  const CHECKBOX = /^(\s*[-*]\s+\[)([ xX])(\]\s.*)$/;
  const VERIFY_TAG = /\[verify:[A-Za-z0-9_-]+\]/;

  const actionable = [];
  const errors = [];

  for (const id of ids) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const idPattern = new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`);
    const matches = [];
    lines.forEach((line, index) => {
      if (!CHECKBOX.test(line)) return;
      if (idPattern.test(line)) matches.push(index);
    });

    if (matches.length === 0) {
      errors.push(`${id}: not found in ${tasksFile}`);
      continue;
    }
    if (matches.length > 1) {
      errors.push(`${id}: ambiguous, matches ${matches.length} task lines`);
      continue;
    }

    const index = matches[0];
    const line = lines[index];
    if (VERIFY_TAG.test(line)) {
      errors.push(
        `${id}: carries a [verify:*] tag — derive it from gate evidence with reconcile-task-ledger.sh, do not mark it here`
      );
      continue;
    }

    const checkbox = CHECKBOX.exec(line);
    const already = checkbox[2] === 'x' || checkbox[2] === 'X';
    if (already) {
      actionable.push({ id, line: index + 1, action: 'already' });
      continue;
    }
    if (!dryRun) {
      lines[index] = `${checkbox[1]}x${checkbox[3]}`;
    }
    actionable.push({ id, line: index + 1, action: 'ticked' });
  }

  if (errors.length > 0) {
    if (!quiet) {
      for (const error of errors) log(`❌ [MARK TASK] ${error}`);
    }
    return 2;
  }

  const anyTicked = actionable.some((entry) => entry.action === 'ticked');
  if (!dryRun && anyTicked) {
    fs.writeFileSync(absTasksFile, lines.join('\n'), 'utf8');
  }

  if (!quiet) {
    for (const entry of actionable) {
      const verb =
        entry.action === 'already' ? 'already checked' : dryRun ? 'would mark' : 'marked';
      log(`✓ [MARK TASK] ${verb} ${entry.id} (line ${entry.line})`);
    }
  }

  if (evidenceDir && !dryRun && anyTicked) {
    try {
      const absEvDir = resolveCwd(evidenceDir);
      fs.mkdirSync(absEvDir, { recursive: true });
      const record = {
        timestamp: new Date().toISOString(),
        gate_timestamp: gateTimestamp,
        tasks: ids,
        evidence_type: 'task_tick',
      };
      fs.appendFileSync(
        path.join(absEvDir, 'task-ticks.jsonl'),
        `${JSON.stringify(record)}\n`,
        'utf8'
      );
    } catch {
      // best-effort audit append
    }
  }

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
  process.exit(runMarkTaskDone(process.argv.slice(2)));
}
