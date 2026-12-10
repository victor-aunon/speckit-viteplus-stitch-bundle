#!/usr/bin/env node
/**
 * check-blast-radius.mjs — Blast Radius & Circuit Breaker Quality Gate.
 *
 * Enforces:
 *   1. Blast Radius Control: prevents autonomous agents from modifying
 *      protected tooling/gate configs or files outside the target feature scope.
 *   2. Circuit Breaker (Anti-Loop): halts execution when consecutive failures
 *      exceed threshold (default: 3).
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROTECTED_PATTERNS,
  isInScopePath,
  isSharedScopePath,
  resolveProjectRoot,
  resolveGitOwnership,
  listGitModifiedFiles,
  emitTelemetry,
  resolveDefaultStateDir,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: check-blast-radius.sh [options]

Protects repository scope and prevents infinite agent repair loops.

Options:
  --help                  Show this help message
  --dry-run               Simulate checks without modifying state
  --scope=<path>          Allowed feature slice directory (e.g. src/features/billing)
  --check-scope           Verify git modified files stay within scope and do not touch protected files
  --check-breaker         Verify circuit breaker is not currently tripped
  --record-failure        Increment failure counter; trip if threshold reached
  --record-success        Reset failure counter to 0
  --reset                 Manually reset the circuit breaker counter
  --source=<origin>       Who asked for a --reset, recorded in telemetry. Use
                          \`workflow\` for a loop iteration, \`human\` when a person
                          follows the abort message. Omitting it records
                          \`unspecified\`, which is how an agent-driven reset is
                          distinguished after the fact: all three are the same
                          shell command in the same work tree, so without this
                          field they are indistinguishable in the event log.
  --max-failures=<N>      Maximum consecutive failures before tripping (default: 3)
  --state-dir=<path>      Directory for circuit breaker state (default: .specify or /tmp)
  --require-git           Fail when the project root is not its own git repository
  --allow-foreign-git     Allow an ancestor git repository (dangerous: audits the
                          ancestor repo, not this project)

Exit Codes:
  0                       All checks passed / Breaker is healthy
  1                       Blast radius violation or Circuit Breaker tripped
  2                       Configuration error
`;

export function parseBlastRadiusArgs(argv, env = process.env) {
  const opts = {
    help: false,
    dryRun: false,
    checkScope: false,
    checkBreaker: false,
    recordFailure: false,
    recordSuccess: false,
    resetBreaker: false,
    resetSource: '',
    scopeDir: '',
    maxFailures: 3,
    stateDir: '',
    requireGit: env.SPECIFY_REQUIRE_GIT === 'true',
    allowForeignGit: env.SPECIFY_ALLOW_FOREIGN_GIT === 'true',
  };

  for (const arg of argv) {
    if (arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg.startsWith('--scope=')) opts.scopeDir = arg.slice('--scope='.length);
    else if (arg === '--check-scope') opts.checkScope = true;
    else if (arg === '--check-breaker') opts.checkBreaker = true;
    else if (arg === '--record-failure') opts.recordFailure = true;
    else if (arg === '--record-success') opts.recordSuccess = true;
    else if (arg === '--reset') opts.resetBreaker = true;
    else if (arg.startsWith('--source=')) opts.resetSource = arg.slice('--source='.length);
    else if (arg.startsWith('--max-failures=')) {
      const parsed = Number.parseInt(arg.slice('--max-failures='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) opts.maxFailures = parsed;
    } else if (arg.startsWith('--state-dir=')) {
      opts.stateDir = arg.slice('--state-dir='.length);
    } else if (arg === '--require-git') opts.requireGit = true;
    else if (arg === '--allow-foreign-git') opts.allowForeignGit = true;
  }

  // Sanitize before reaching telemetry JSON
  opts.resetSource = opts.resetSource.replace(/[^A-Za-z0-9_-]/g, '') || 'unspecified';
  return opts;
}

export function runBlastRadius(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  const opts = parseBlastRadiusArgs(argv, env);
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const stateDir = opts.stateDir || resolveDefaultStateDir(cwd);
  const stateFile = path.join(stateDir, '.circuit-breaker-state');

  const getFailureCount = () => {
    try {
      const raw = fs.readFileSync(stateFile, 'utf8').trim();
      const parsed = Number.parseInt(raw, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    } catch {
      return 0;
    }
  };

  const setFailureCount = (count) => {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(stateFile, String(count), 'utf8');
    } catch {
      // ignore state write errors on read-only fs
    }
  };

  const emitCbTelemetry = (event, status, detailsObj) => {
    const args = [`--event=${event}`, '--gate=check-blast-radius', `--status=${status}`];
    if (opts.scopeDir) args.push(`--scope=${opts.scopeDir}`);
    if (detailsObj) args.push(`--details=${JSON.stringify(detailsObj)}`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  // 1. Reset / Success handling
  if (opts.resetBreaker || opts.recordSuccess) {
    if (!opts.dryRun) {
      setFailureCount(0);
    }
    emitCbTelemetry('circuit_breaker', 'reset', { failures: 0, source: opts.resetSource });
    log('✓ Circuit breaker counter reset to 0.');
    return 0;
  }

  // 2. Check Breaker State
  if (opts.checkBreaker) {
    const currentCount = getFailureCount();
    if (currentCount >= opts.maxFailures) {
      log(
        `❌ [CIRCUIT BREAKER TRIPPED]: Maximum retry attempts (${opts.maxFailures}) exceeded for this task.`
      );
      log(`   Current consecutive failure count: ${currentCount}.`);
      log('   Execution is halted to prevent degradation loops and uncontrolled token expenditure.');
      log(
        "   Action required: Inspect failures, revert uncommitted regressions with 'git checkout/restore .',"
      );
      log("   and reset with 'check-blast-radius.sh --reset'.");
      emitCbTelemetry('circuit_breaker', 'tripped', {
        failures: currentCount,
        max_failures: opts.maxFailures,
      });
      return 1;
    }
    log(`✓ Circuit breaker is healthy (failures: ${currentCount} / ${opts.maxFailures}).`);
    emitCbTelemetry('circuit_breaker', 'healthy', {
      failures: currentCount,
      max_failures: opts.maxFailures,
    });
    if (!opts.checkScope && !opts.recordFailure) {
      return 0;
    }
  }

  // 3. Record Failure
  if (opts.recordFailure) {
    const currentCount = getFailureCount();
    const newCount = currentCount + 1;
    if (!opts.dryRun) {
      setFailureCount(newCount);
    }
    log(
      `⚠️ [CIRCUIT BREAKER WARNING]: Gate failure recorded (attempt ${newCount} of ${opts.maxFailures}).`
    );
    if (newCount >= opts.maxFailures) {
      log(
        `❌ [CIRCUIT BREAKER TRIPPED]: Consecutive failure threshold reached (${newCount} / ${opts.maxFailures}).`
      );
      log('   Halting execution immediately to prevent damage to the repository.');
      emitCbTelemetry('circuit_breaker', 'tripped', {
        failures: newCount,
        max_failures: opts.maxFailures,
      });
      return 1;
    }
    emitCbTelemetry('circuit_breaker', 'failure_recorded', {
      failures: newCount,
      max_failures: opts.maxFailures,
    });
    return 0;
  }

  // 4. Scope and Protected Files Check (Blast Radius)
  if (opts.checkScope || !opts.checkBreaker) {
    log('======================================================================');
    log('[BLAST RADIUS GATE] Verifying modified file boundaries');
    log('======================================================================');

    const projectRoot = resolveProjectRoot(cwd);
    const { gitToplevel, gitOwned } = resolveGitOwnership(projectRoot, env);

    if (!gitToplevel) {
      if (opts.requireGit) {
        log('❌ [BLAST RADIUS GATE FAILED]: --require-git was passed but no git repository was found.');
        log(`   Run 'git init' in ${projectRoot} and commit a baseline.`);
        return 1;
      }
      log('ℹ️  Not inside a git repository; skipping git blast radius scan.');
      return 0;
    }

    if (!gitOwned && !opts.allowForeignGit) {
      log('❌ [BLAST RADIUS GATE FAILED]: project root is not its own git repository.');
      log(`   Project root : ${projectRoot}`);
      log(`   Inherited git: ${gitToplevel}`);
      log("   Auditing that repository would report unrelated files as this project's blast radius.");
      log(
        `   Fix: run 'git init' in ${projectRoot} and commit a baseline, or pass --allow-foreign-git.`
      );
      return 1;
    }

    const modifiedFiles = listGitModifiedFiles(projectRoot, env);
    if (modifiedFiles.length === 0) {
      log('✓ No modified files detected in working tree.');
      return 0;
    }

    let violations = 0;
    for (const file of modifiedFiles) {
      for (const protectedPattern of PROTECTED_PATTERNS) {
        if (file.includes(protectedPattern)) {
          log(
            `❌ [BLAST RADIUS VIOLATION]: Modification to protected tooling/gate file detected: ${file}`
          );
          violations += 1;
        }
      }

      if (opts.scopeDir) {
        const isAppSource =
          file.startsWith('src/') || file.startsWith('app/') || file.startsWith('pages/');
        if (
          isAppSource &&
          !isInScopePath(file, opts.scopeDir) &&
          !isSharedScopePath(file)
        ) {
          log(
            `❌ [BLAST RADIUS VIOLATION]: File '${file}' is outside target feature scope '${opts.scopeDir}'.`
          );
          violations += 1;
        }
      }
    }

    if (violations > 0) {
      log('');
      log(`❌ [BLAST RADIUS GATE FAILED]: ${violations} file boundary violation(s) detected.`);
      log('   Autonomous agents may only modify files within their assigned feature scope,');
      log('   and may never modify quality gates, constitution rules, or tooling scripts.');
      emitCbTelemetry('blast_radius', 'failed', { violations });
      return 1;
    }

    log(`✓ All ${modifiedFiles.length} modified file(s) are within legitimate boundaries.`);
    emitCbTelemetry('blast_radius', 'passed', { modified_files: modifiedFiles.length });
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
  process.exit(runBlastRadius(process.argv.slice(2)));
}
