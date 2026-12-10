#!/usr/bin/env node
/**
 * check-quality-gate.mjs — Deterministic Quality Gate for Spec Kit powered by Vite+ (vp).
 *
 * Validates:
 *   1. Git repository ownership & Blast Radius / Circuit Breaker pre-flight
 *   2. Installed node_modules when package.json is present
 *   3. Delta-only Anti-Tampering (suppressions, bundler rule weakening/exclusions,
 *      broad ignore-file bypasses, neutralized package.json quality scripts)
 *   4. Centralized, typed environment variable access (check-env-config.sh)
 *   5. Code formatting, Airbnb/Oxlint rules, TypeScript types & complexity (vp check),
 *      with safe auto-formatting for mechanical formatting-only findings
 *   6. Regression Gate (real executed-test count > 0 unless --allow-no-tests)
 *   7. Build Gate (project build script or Vite+ fallback)
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PROTECTED_PATTERNS,
  isProtectedPath,
  resolveProjectRoot,
  resolveGitOwnership,
  listGitModifiedFiles,
  resolveActiveFeatureDir,
  writeEvidenceWithHistory,
  commandExists,
  runToolCapture,
  emitTelemetry,
  isNoCacheRequested,
  computeTreeFingerprint,
  readGateCache,
  writeGateCache,
  clearGateCache,
} from './gate-shared.mjs';
import { runBlastRadius } from './check-blast-radius.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: check-quality-gate.sh [options]

Deterministic Quality Gate for Spec Kit with Vite+ (vp).
Verifies formatting, types, Airbnb style rules, complexity limits, architectural boundaries,
centralized/typed environment variable access, blast radius scope, and automated regression test suite.

Options:
  --help           Show this help message
  --dry-run        Verify tooling availability without running full check
  --fix            Automatically fix formatting and auto-fixable lint issues
  --skip-tests     Skip running the automated test suite (evidence: skipped)
  --allow-no-tests Allow a test run that executes zero tests (evidence: skipped).
                   Without this flag, zero executed tests FAIL the gate.
  --require-git    Fail when the project root is not its own git repository
  --allow-foreign-git  Allow running inside an ancestor git repository instead of
                   the project root (dangerous: blast radius would audit the
                   ancestor repo, not this project)
  --skip-build     Skip application compilation and build verification
  --scope=<path>   Restrict allowed modifications to a feature slice (e.g. src/features/billing).
                   Also narrows the env-config audit and regression tests to that slice.
  --feature-dir=<path>  Target feature directory (e.g. specs/001-feature)
  --evidence-dir=<path> Directory to write machine evidence JSON (default: <feature-dir>/evidence)
  --reset-breaker  Reset the consecutive failure circuit breaker counter
  --no-cache       Bypass tree-fingerprint gate cache and force full re-execution

Exit Codes:
  0                All checks passed successfully
  1                Linting, type, complexity, architectural, blast radius, or test violations
  2                Missing dependencies or runtime tools
`;

export { PROTECTED_PATTERNS };

export function parseQualityGateArgs(argv, cwd = process.cwd(), env = process.env) {
  const opts = {
    help: false,
    dryRun: false,
    autoFix: false,
    skipTests: false,
    skipBuild: false,
    allowNoTests: env.SPECIFY_ALLOW_NO_TESTS === 'true',
    requireGit: env.SPECIFY_REQUIRE_GIT === 'true',
    allowForeignGit: env.SPECIFY_ALLOW_FOREIGN_GIT === 'true',
    scopeDir: '',
    resetBreaker: false,
    noCache: isNoCacheRequested(argv, env),
    featureDir: '',
    evidenceDir: '',
  };

  for (const arg of argv) {
    if (arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--fix') opts.autoFix = true;
    else if (arg === '--skip-tests') opts.skipTests = true;
    else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--allow-no-tests') opts.allowNoTests = true;
    else if (arg === '--require-git') opts.requireGit = true;
    else if (arg === '--allow-foreign-git') opts.allowForeignGit = true;
    else if (arg.startsWith('--scope=')) opts.scopeDir = arg.slice('--scope='.length);
    else if (arg.startsWith('--feature-dir=')) opts.featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--evidence-dir=')) {
      opts.evidenceDir = arg.slice('--evidence-dir='.length);
    } else if (arg === '--reset-breaker') opts.resetBreaker = true;
    else if (arg === '--no-cache') opts.noCache = true;
  }

  if (opts.help) {
    return opts;
  }

  if (!opts.scopeDir && env.SPECIFY_SCOPE) {
    opts.scopeDir = env.SPECIFY_SCOPE;
  }

  opts.featureDir = resolveActiveFeatureDir(cwd, opts.featureDir, env);

  if (!opts.evidenceDir && opts.featureDir) {
    const absFeature = path.isAbsolute(opts.featureDir)
      ? opts.featureDir
      : path.join(cwd, opts.featureDir);
    if (fs.existsSync(absFeature) && fs.statSync(absFeature).isDirectory()) {
      opts.evidenceDir = path.join(opts.featureDir, 'evidence');
    }
  }

  return opts;
}

/** Extracts unformatted file paths listed by `vp check` as `path (12ms)`. */
export function unformattedFiles(logText) {
  if (!logText) return [];
  const found = new Set();
  for (const line of String(logText).split(/\r?\n/)) {
    const match = /^(.*) \(\d+ms\)$/.exec(line);
    if (match) {
      const cleaned = match[1].replace(/^\.\//, '');
      if (cleaned) found.add(cleaned);
    }
  }
  return [...found].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** True when at least one unformatted file was reported and ALL are protected. */
export function unformattedProtectedOnly(logText) {
  const files = unformattedFiles(logText);
  if (files.length === 0) return false;
  return files.every((file) => isProtectedPath(file));
}

/** True when every unformatted file is documentation (`*.md`) or `package.json`. */
export function unformattedDocsOnly(logText) {
  const files = unformattedFiles(logText);
  if (files.length === 0) return false;
  return files.every((file) => file.endsWith('.md') || file === 'package.json');
}

/** True when the ONLY finding `vp check` reported is formatting (no lint/type issues). */
export function formattingOnly(logText) {
  if (!logText) return false;
  return /Formatting issues found/i.test(logText) && !/Lint or type issues found/i.test(logText);
}

/** Strips ANSI CSI sequences and converts bare `\r` into `\n` for test report parsing. */
export function normalizeTestLog(rawLog) {
  return String(rawLog || '')
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\r/g, '\n');
}

/** Parses executed test count across Vitest, Jest, Mocha, and `node --test`. */
export function countExecutedTests(rawLog) {
  if (rawLog === undefined || rawLog === null) return 'unknown';
  const clean = normalizeTestLog(rawLog);

  if (/No test files found|No tests found|no tests to run/i.test(clean)) {
    return 0;
  }

  const lines = clean.split('\n');
  const anchored = lines.filter((line) => /^\s*Tests:?\s/.test(line));
  let summary = anchored.at(-1) || '';
  if (!summary) {
    const unanchored = lines.filter((line) => /(^|\s)Tests:?\s+\d+/.test(line));
    summary = unanchored.at(-1) || '';
  }

  if (summary) {
    // vitest: "Tests  12 passed (13)"
    const paren = /\((\d+)\)/.exec(summary);
    if (paren) return Number.parseInt(paren[1], 10);
    // jest: "Tests: 3 passed, 3 total"
    const jestTotal = /,?\s(\d+)\s+total/.exec(summary);
    if (jestTotal) return Number.parseInt(jestTotal[1], 10);
    const firstNum = /(\d+)/.exec(summary);
    if (firstNum) return Number.parseInt(firstNum[1], 10);
  }

  // mocha: "  7 passing"
  const mochaMatches = [...clean.matchAll(/(\d+) passing/g)];
  if (mochaMatches.length > 0) {
    return Number.parseInt(mochaMatches.at(-1)[1], 10);
  }

  // node --test: "# pass 15"
  const nodeMatches = lines
    .map((line) => /^# pass\s+(\d+)/.exec(line))
    .filter(Boolean);
  if (nodeMatches.length > 0) {
    return Number.parseInt(nodeMatches.at(-1)[1], 10);
  }

  return 'unknown';
}

const BROAD_SRC_EXCLUSION_PATTERNS = new Set([
  'src',
  'src/',
  'src/*',
  'src/**',
  '/src',
  '/src/',
  '/src/*',
  '/src/**',
  'app',
  'app/',
  'app/*',
  'app/**',
  '/app',
  '/app/',
  '/app/*',
  '/app/**',
  '*',
  '**',
  '**/*',
]);

function gitDiffLines(repoDir, paths, prefixRegex, env) {
  const res = spawnSync('git', ['-C', repoDir, 'diff', 'HEAD', '-U0', '--', ...paths], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout.split(/\r?\n/).filter((line) => prefixRegex.test(line));
}

function inspectAntiTampering(projectRoot, cwd, env, log) {
  let violations = 0;

  // A. New compiler/linter suppressions in git delta or untracked files under src/, app/, pages/
  const suppressionRegex = /(@ts-ignore|@ts-nocheck|eslint-disable|oxlint-disable)/;
  const auditedRoots = ['src', 'app', 'pages'].filter((dir) =>
    fs.existsSync(path.join(projectRoot, dir))
  );
  const newSuppressions =
    auditedRoots.length > 0
      ? gitDiffLines(projectRoot, auditedRoots, /^\+[^+]/, env).filter((line) =>
          suppressionRegex.test(line)
        )
      : [];

  const untrackedRes =
    auditedRoots.length > 0
      ? spawnSync(
          'git',
          ['-C', projectRoot, 'ls-files', '--others', '--exclude-standard', ...auditedRoots],
          { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }
        )
      : { status: 0, stdout: '' };
  if (untrackedRes.status === 0 && untrackedRes.stdout) {
    for (const rel of untrackedRes.stdout.split(/\r?\n/).filter(Boolean)) {
      const fullPath = path.join(projectRoot, rel);
      try {
        const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
        lines.forEach((content, idx) => {
          if (suppressionRegex.test(content)) {
            newSuppressions.push(`${fullPath}:${idx + 1}:${content}`);
          }
        });
      } catch {
        // skip unreadable binary/broken symlink
      }
    }
  }

  if (newSuppressions.length > 0) {
    log('');
    log(
      '❌ [ANTI-TAMPERING VIOLATION]: Prohibited compiler/linter suppression comments added in code:'
    );
    for (const sup of newSuppressions) log(`   ${sup}`);
    log(
      '   Using @ts-ignore, @ts-nocheck, eslint-disable, or oxlint-disable to bypass quality gates is forbidden.'
    );
    violations += 1;
  }

  // B. Deleting or weakening quality rules in vite.config.* / vitest.config.*
  const configDeletions = gitDiffLines(
    projectRoot,
    ['vite.config.*', 'vitest.config.*'],
    /^-[^-]/,
    env
  ).filter((line) =>
    /('complexity'|no-restricted-imports|max-lines-per-function|@shadcn\/lint)/.test(line)
  );
  if (configDeletions.length > 0) {
    log('');
    log(
      '❌ [ANTI-TAMPERING VIOLATION]: Deleting or weakening quality rules in bundler config is prohibited:'
    );
    log(configDeletions.join('\n'));
    violations += 1;
  }

  // B2. Adding exclusions (`ignorePatterns`), switching typeCheck off, or downgrading rules
  const configAdditions = gitDiffLines(
    projectRoot,
    ['vite.config.*', 'vitest.config.*'],
    /^\+[^+]/,
    env
  );
  if (configAdditions.length > 0) {
    const addedBypass = configAdditions.filter((line) => /ignorePatterns/.test(line));
    const typecheckOff = configAdditions.filter((line) =>
      /(typeCheck|typeAware)\s*:\s*false/.test(line)
    );
    const ruleDowngraded = configAdditions.filter((line) =>
      /(complexity|max-lines-per-function|max-depth|max-params|max-statements|no-restricted-imports|no-multi-comp).*(off|warn)/.test(
        line
      )
    );

    if (addedBypass.length > 0 || typecheckOff.length > 0 || ruleDowngraded.length > 0) {
      log('');
      log(
        '❌ [ANTI-TAMPERING VIOLATION]: Adding an exclusion, or disabling a check, in the bundler config is prohibited:'
      );
      if (addedBypass.length > 0) log(addedBypass.join('\n'));
      if (typecheckOff.length > 0) log(typecheckOff.join('\n'));
      if (ruleDowngraded.length > 0) log(ruleDowngraded.join('\n'));
      log('   An exclusion narrows what the gate can see; that is the gate grading itself.');
      log('   If the change is legitimate, commit it: this check reads the working tree,');
      log('   so a committed decision is audited history instead of an unrecorded edit.');
      violations += 1;
    }
  }

  // B3. Broad src exclusions in .prettierignore or .gitignore
  const broadExclusions = [];
  for (const ignoreName of ['.prettierignore', '.gitignore']) {
    const ignorePath = path.join(projectRoot, ignoreName);
    if (!fs.existsSync(ignorePath)) continue;
    try {
      const lines = fs.readFileSync(ignorePath, 'utf8').split(/\r?\n/);
      for (const rawLine of lines) {
        const trimmed = rawLine.replace(/\s+/g, '');
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (BROAD_SRC_EXCLUSION_PATTERNS.has(trimmed)) {
          broadExclusions.push(`${ignoreName}: ${rawLine}`);
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  if (broadExclusions.length > 0) {
    log('');
    log(
      '❌ [ANTI-TAMPERING VIOLATION]: An ignore file excludes the whole application from the formatter:'
    );
    for (const entry of broadExclusions) log(`   ${entry}`);
    log('   `vp check` reads .prettierignore and .gitignore, so this turns the formatting');
    log('   check off for src/ instead of fixing the code.');
    violations += 1;
  }

  // C. Neutralization of test/check scripts in package.json
  const pkgAdditions = gitDiffLines(cwd, ['package.json'], /^\+[^+]/, env).filter((line) =>
    /"(test|check)"\s*:\s*"(echo\b|true\b|exit\s+0\b|:|"")/.test(line)
  );
  if (pkgAdditions.length > 0) {
    log('');
    log('❌ [ANTI-TAMPERING VIOLATION]: Neutralizing quality scripts in package.json is prohibited:');
    log(pkgAdditions.join('\n'));
    violations += 1;
  }

  return violations;
}

function resolveVpEngine(cwd, env) {
  if (commandExists('vp', env)) {
    return { vpCmd: 'vp', bin: 'vp', prefixArgs: [] };
  }
  const localVp = path.join(cwd, 'node_modules/.bin/vp');
  if (fs.existsSync(localVp)) {
    return { vpCmd: './node_modules/.bin/vp', bin: './node_modules/.bin/vp', prefixArgs: [] };
  }
  if (commandExists('npx', env)) {
    return { vpCmd: 'npx -p vite-plus vp', bin: 'npx', prefixArgs: ['-p', 'vite-plus', 'vp'] };
  }
  return { vpCmd: '', bin: '', prefixArgs: [] };
}

export function runQualityGate(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let opts;
  try {
    opts = parseQualityGateArgs(argv, cwd, env);
  } catch (err) {
    if (err && err.code === 'AMBIGUOUS_FEATURE_DIR') {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const startTimeMs = Date.now();
  let scopeDir = opts.scopeDir;
  let vpCmd = '';
  let testsExecuted = '';
  let regressionOverride = '';
  let failureOutput = '';
  let failureExit = '';
  let failureLog = '';

  const evidenceDirAbs = opts.evidenceDir
    ? path.isAbsolute(opts.evidenceDir)
      ? opts.evidenceDir
      : path.join(cwd, opts.evidenceDir)
    : '';

  const projectRoot = resolveProjectRoot(cwd);
  const { gitToplevel, gitOwned } = resolveGitOwnership(projectRoot, env);
  const resolvedVpBinForCache = commandExists('vp', env) || '';
  const getCacheParams = () => ({
    scopeDir,
    skipTests: opts.skipTests,
    skipBuild: opts.skipBuild,
    allowNoTests: opts.allowNoTests,
    vpBin: resolvedVpBinForCache,
  });

  const emitGateTelemetry = (status, code) => {
    const durMs = Math.max(0, Date.now() - startTimeMs);
    const args = [
      '--gate=check-quality-gate',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (testsExecuted !== '' && testsExecuted !== 'unknown') {
      args.push(`--details=${JSON.stringify({ tests_executed: Number(testsExecuted) })}`);
    }
    if (scopeDir) args.push(`--scope=${scopeDir}`);
    if (opts.featureDir) args.push(`--feature-dir=${opts.featureDir}`);
    if (opts.evidenceDir) {
      args.push(`--evidence-file=${path.join(opts.evidenceDir, 'quality-gate.json')}`);
    }
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const captureFailureOutput = (rawLog, exitCode) => {
    failureExit = exitCode;
    if (!rawLog) return;
    if (evidenceDirAbs) {
      try {
        fs.mkdirSync(evidenceDirAbs, { recursive: true });
        fs.writeFileSync(path.join(evidenceDirAbs, 'quality-gate.log'), rawLog, 'utf8');
        failureLog = 'quality-gate.log';
      } catch {
        // ignore write failure
      }
    }
    const lines = String(rawLog).split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    failureOutput = lines
      .slice(-120)
      .map((line) => line.slice(0, 500))
      .join('\n');
  };

  const writeEvidence = (status, failedStep = 'none') => {
    if (status !== 'failed' && evidenceDirAbs) {
      try {
        fs.rmSync(path.join(evidenceDirAbs, 'quality-gate.log'), { force: true });
      } catch {
        // ignore
      }
    }
    if (!evidenceDirAbs) return;

    const stepsOrder = [
      'circuit_breaker',
      'git_root',
      'dependencies',
      'anti_tampering',
      'blast_radius',
      'env_config',
      'code_quality',
      'regression_tests',
      'build',
    ];
    const failedIndex = failedStep !== 'none' ? stepsOrder.indexOf(failedStep) : -1;
    const getStatus = (stepName, index) => {
      if (failedIndex !== -1) {
        if (index === failedIndex) return 'failed';
        if (index > failedIndex) return 'unreached';
      }
      if (stepName === 'regression_tests') {
        if (regressionOverride === 'skipped' || opts.skipTests) return 'skipped';
      }
      if (stepName === 'build' && opts.skipBuild) return 'skipped';
      if (stepName === 'git_root') return gitToplevel ? 'passed' : 'skipped';
      return stepName === 'circuit_breaker' ? 'healthy' : 'passed';
    };

    const parsedTests = testsExecuted === '' ? Number.NaN : Number(testsExecuted);
    const parsedExit = failureExit === '' ? Number.NaN : Number(failureExit);

    const failure =
      status === 'failed' && failureOutput
        ? {
            ...(failedStep !== 'none' ? { step: failedStep } : {}),
            ...(Number.isFinite(parsedExit) ? { exit_code: parsedExit } : {}),
            ...(failureLog ? { output_file: failureLog } : {}),
            output: failureOutput,
          }
        : undefined;

    const finalFp = gitOwned ? computeTreeFingerprint(projectRoot, env) : '';

    const written = writeEvidenceWithHistory(path.join(evidenceDirAbs, 'quality-gate.json'), {
      gate: 'check-quality-gate',
      status,
      ...(failedStep !== 'none' ? { failed_step: failedStep } : {}),
      ...(scopeDir ? { scope: scopeDir } : {}),
      ...(opts.featureDir ? { feature_dir: opts.featureDir } : {}),
      ...(projectRoot ? { project_root: projectRoot } : {}),
      ...(gitToplevel ? { git_toplevel: gitToplevel } : {}),
      ...(vpCmd ? { engine: vpCmd } : {}),
      ...(Number.isFinite(parsedTests) ? { tests_executed: parsedTests } : {}),
      ...(finalFp ? { tree_fingerprint: finalFp } : {}),
      cached: false,
      ...(failure ? { failure } : {}),
      checks: {
        circuit_breaker: getStatus('circuit_breaker', 0),
        git_root: getStatus('git_root', 1),
        dependencies: getStatus('dependencies', 2),
        anti_tampering: getStatus('anti_tampering', 3),
        blast_radius: getStatus('blast_radius', 4),
        env_config: getStatus('env_config', 5),
        code_quality: getStatus('code_quality', 6),
        regression_tests: getStatus('regression_tests', 7),
        build: getStatus('build', 8),
      },
      evidence_type: 'deterministic_quality_gate',
    });

    if (status === 'passed' && !opts.dryRun && !opts.autoFix && finalFp) {
      writeGateCache({
        projectRoot,
        gate: 'check-quality-gate',
        treeFingerprint: finalFp,
        params: getCacheParams(),
        payload: written,
      });
    } else if (status === 'failed') {
      clearGateCache(projectRoot, 'check-quality-gate');
    }
  };

  // Git ownership check
  if (!gitOwned && !opts.allowForeignGit && !opts.dryRun) {
    if (gitToplevel) {
      log('❌ [QUALITY GATE FAILED]: Project root is NOT its own git repository.');
      log(`   Project root : ${projectRoot}`);
      log(`   Inherited git: ${gitToplevel}`);
      log(
        '   Anti-tampering and blast radius would audit the ancestor repository instead of this project.'
      );
      log(
        `   Fix: run 'git init' in ${projectRoot} (and commit a baseline), or pass --allow-foreign-git.`
      );
      writeEvidence('failed', 'git_root');
      emitGateTelemetry('failed', 1);
      return 1;
    }
    if (opts.requireGit) {
      log('❌ [QUALITY GATE FAILED]: --require-git was passed but no git repository was found.');
      log(`   Run 'git init' in ${projectRoot} and commit a baseline.`);
      writeEvidence('failed', 'git_root');
      emitGateTelemetry('failed', 1);
      return 1;
    }
    log(`⚠️  [QUALITY GATE WARNING]: no git repository at project root (${projectRoot}).`);
    log("   Anti-tampering and blast radius checks are disabled until 'git init' is run.");
  }

  // Auto-detect scope from git status when unambiguous single slice
  if (!scopeDir && gitOwned) {
    const slices = [
      ...new Set(
        listGitModifiedFiles(projectRoot, env)
          .filter((file) => /^src\/features\/[^/]+/.test(file))
          .map((file) => file.split('/').slice(0, 3).join('/'))
      ),
    ].sort();
    if (slices.length === 1) {
      scopeDir = slices[0];
      log(`ℹ️  Auto-detected feature scope from git status: ${scopeDir}`);
    }
  }

  log('======================================================================');
  log('[QUALITY GATE] Starting deterministic quality check with Vite+');
  log('======================================================================');

  const blastCheckPath = path.join(scriptDir, 'check-blast-radius.sh');
  const hasBlastCheck = fs.existsSync(blastCheckPath);

  const recordFailure = () => {
    if (hasBlastCheck) {
      runBlastRadius(['--record-failure'], { cwd, env, scriptDir, log: () => {} });
    }
  };

  const recordSuccess = () => {
    if (hasBlastCheck) {
      runBlastRadius(['--record-success'], { cwd, env, scriptDir, log: () => {} });
    }
  };

  // 1. Circuit Breaker pre-flight and Blast Radius scope check
  if (opts.resetBreaker && hasBlastCheck) {
    runBlastRadius(['--reset', '--source=quality-gate-flag'], { cwd, env, scriptDir, log });
  }

  if (!opts.dryRun && hasBlastCheck) {
    const cbStatus = runBlastRadius(['--check-breaker'], { cwd, env, scriptDir, log });
    if (cbStatus !== 0) {
      writeEvidence('failed', 'circuit_breaker');
      emitGateTelemetry('failed', 1);
      return 1;
    }

    const scopeArgs = ['--check-scope', ...(scopeDir ? [`--scope=${scopeDir}`] : [])];
    const brStatus = runBlastRadius(scopeArgs, { cwd, env, scriptDir, log });
    if (brStatus !== 0) {
      recordFailure();
      writeEvidence('failed', 'blast_radius');
      emitGateTelemetry('failed', 1);
      return 1;
    }
  }

  // 2. Verify dependencies exist if package.json is present
  if (
    !opts.dryRun &&
    fs.existsSync(path.join(cwd, 'package.json')) &&
    !fs.existsSync(path.join(cwd, 'node_modules'))
  ) {
    log('');
    log(
      "❌ [QUALITY GATE FAILED]: 'package.json' exists but 'node_modules/' directory is missing."
    );
    log('   Dependencies must be installed before running quality checks.');
    log("   Run 'npm install' or 'vp install' in the terminal.");
    recordFailure();
    writeEvidence('failed', 'dependencies');
    emitGateTelemetry('failed', 1);
    return 1;
  }

  // 3. Anti-Tampering & Code Integrity Gate (Delta-only, brownfield-safe)
  if (!opts.dryRun && gitOwned) {
    const tamperingViolations = inspectAntiTampering(projectRoot, cwd, env, log);
    if (tamperingViolations > 0) {
      log('');
      log(
        '❌ [QUALITY GATE FAILED]: Code or gate tampering detected. Fix the root issues in application code.'
      );
      recordFailure();
      writeEvidence('failed', 'anti_tampering');
      emitGateTelemetry('failed', 1);
      return 1;
    }
  }

  // 3b. Tree-fingerprint cache lookup (only after breaker, blast-radius, deps & anti-tampering pass)
  if (!opts.dryRun && !opts.autoFix && gitOwned && evidenceDirAbs) {
    const currentFp = computeTreeFingerprint(projectRoot, env);
    const cachedPayload = readGateCache({
      projectRoot,
      gate: 'check-quality-gate',
      treeFingerprint: currentFp,
      params: getCacheParams(),
      evidencePath: path.join(evidenceDirAbs, 'quality-gate.json'),
      noCache: opts.noCache,
      env,
    });
    if (cachedPayload) {
      if (typeof cachedPayload.tests_executed === 'number') {
        testsExecuted = String(cachedPayload.tests_executed);
      }
      writeEvidenceWithHistory(path.join(evidenceDirAbs, 'quality-gate.json'), {
        ...cachedPayload,
        tree_fingerprint: currentFp,
        cached: true,
      });
      recordSuccess();
      emitGateTelemetry('passed', 0);
      log(
        `⚡ [QUALITY GATE CACHE HIT]: Working tree & flags unchanged (${currentFp.slice(0, 12)}). Reusing verified pass (pass --no-cache to force re-run).`
      );
      log('');
      log('✅ [QUALITY GATE PASSED]: All deterministic quality checks passed.');
      return 0;
    }
  }

  // 4. Centralized, typed environment variable access (check-env-config.sh)
  if (!opts.dryRun) {
    const envCheckScript = path.join(scriptDir, 'check-env-config.sh');
    if (fs.existsSync(envCheckScript)) {
      const envArgs = [];
      if (scopeDir) {
        for (const rawScope of scopeDir.split(',')) {
          const trimmed = rawScope.trim();
          if (trimmed) envArgs.push(`--path=${trimmed}`);
        }
        log(`ℹ️  Scoped env-config check active: scanning '${scopeDir}' only`);
      }
      const bashBin =
        process.platform === 'win32' ? commandExists('bash', env) || 'bash' : 'bash';
      const envRes = runToolCapture(bashBin, [envCheckScript, ...envArgs], { cwd, env });
      if (envRes.status !== 0) {
        recordFailure();
        writeEvidence('failed', 'env_config');
        emitGateTelemetry('failed', 1);
        log('');
        log('❌ [QUALITY GATE FAILED]: Environment variable configuration violations detected.');
        return 1;
      }
    } else {
      log('❌ [QUALITY GATE FAILED]: check-env-config.sh is missing from the installed bundle.');
      log('   The environment gate cannot run, so it cannot be reported as passed.');
      log('   Reinstall the bundle (specify bundle install viteplus-stitch) and retry.');
      writeEvidence('failed', 'env_config');
      emitGateTelemetry('failed', 2);
      return 2;
    }
  }

  // 5. Resolve Vite+ (vp) binary
  const engine = resolveVpEngine(cwd, env);
  vpCmd = engine.vpCmd;
  if (!vpCmd) {
    log("⚠️ [QUALITY GATE ERROR]: Neither Vite+ 'vp' command nor 'npx' was found.");
    log('To install Vite+, run: curl -fsSL https://vite.plus | bash');
    emitGateTelemetry('failed', 2);
    return 2;
  }

  log(`✓ Engine detected: ${vpCmd}`);

  if (opts.dryRun) {
    log('✓ [QUALITY GATE]: Dry run completed successfully. Tools are available.');
    emitGateTelemetry('passed', 0);
    return 0;
  }

  // 6. Run unified quality check (`vp check`)
  log('Executing vp check (Airbnb Linter + Oxlint + TypeScript Types + Complexity)...');

  const checkArgs = opts.autoFix
    ? [...engine.prefixArgs, 'check', '--fix']
    : [...engine.prefixArgs, 'check'];
  let checkRun = runToolCapture(engine.bin, checkArgs, { cwd, env });
  let checkStatus = checkRun.status;
  let checkOutput = checkRun.output;

  if (checkStatus !== 0 && !unformattedProtectedOnly(checkOutput)) {
    let autoFormatReason = '';
    if (unformattedDocsOnly(checkOutput)) {
      autoFormatReason = 'documentation/manifest';
    } else if (formattingOnly(checkOutput)) {
      autoFormatReason = 'formatting';
    }

    if (autoFormatReason) {
      const filesToFormat = unformattedFiles(checkOutput);
      if (filesToFormat.length > 0) {
        log('');
        log(
          `ℹ️  Formatting-only failure (${autoFormatReason}); the gate formats it and re-checks:`
        );
        for (const fmtFile of filesToFormat) log(`     ${fmtFile}`);

        const fmtRes = spawnSync(
          engine.bin,
          [...engine.prefixArgs, 'fmt', ...filesToFormat],
          { cwd, env, stdio: 'ignore' }
        );
        if (fmtRes.status === 0) {
          checkRun = runToolCapture(engine.bin, [...engine.prefixArgs, 'check'], { cwd, env });
          checkStatus = checkRun.status;
          checkOutput = checkRun.output;
        }
      }
    }
  }

  if (checkStatus !== 0) {
    recordFailure();
    captureFailureOutput(checkOutput, checkStatus);

    if (unformattedProtectedOnly(checkOutput)) {
      writeEvidence('failed', 'code_quality_protected_formatting');
      emitGateTelemetry('failed', checkStatus);
      log('');
      log('❌ [QUALITY GATE FAILED]: formatting, but only in PROTECTED tooling files.');
      for (const pFile of unformattedFiles(checkOutput)) log(`   ${pFile}`);
      log('');
      log(
        '   These paths are listed in check-blast-radius.sh PROTECTED_PATTERNS: you may'
      );
      log(
        '   not edit them, and `vite.config.ts` (where the formatter ignore list lives)'
      );
      log(
        '   is protected too. `vp check --fix` would satisfy the formatter and trip the'
      );
      log('   anti-tampering gate, so there is no edit inside this project that can pass.');
      log("   This is a bundle defect, not a code defect: the template's");
      log('   IGNORED_GENERATED_PATHS must exclude the protected paths.');
      log('   STOP and escalate to a human instead of modifying the gate.');
      return 1;
    }

    writeEvidence('failed', 'code_quality');
    emitGateTelemetry('failed', checkStatus);
    log('');
    log(`❌ [QUALITY GATE FAILED]: Violations detected in code (exit code: ${checkStatus}).`);
    log('Please fix the issues flagged by Vite+ before proceeding to the next phase.');
    if (failureOutput) {
      log('');
      log(
        `--- output (tail; full log: ${opts.evidenceDir || '.'}/${failureLog || 'quality-gate.log'}) ---`
      );
      log(failureOutput);
    }
    return 1;
  }

  log('✓ Code style, types, complexity, and architectural boundaries passed.');

  // 7. Regression Gate
  if (!opts.skipTests) {
    log('');
    log('Executing automated test suite (Regression Gate)...');

    let pkgRaw = '';
    const pkgPath = path.join(cwd, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        pkgRaw = fs.readFileSync(pkgPath, 'utf8');
      } catch {
        pkgRaw = '';
      }
    }

    const pkgHasVitePlus = /"vite-plus"\s*:/.test(pkgRaw);
    const pkgHasTestScript = /"test"\s*:/.test(pkgRaw);

    let testBin = '';
    let testArgs = [];
    let testDisplay = [];

    if (pkgHasVitePlus) {
      testBin = engine.bin;
      testArgs = [...engine.prefixArgs, 'test', '--run'];
      testDisplay = [vpCmd, 'test', '--run'];
    } else if (pkgHasTestScript) {
      testBin = engine.bin;
      testArgs = [...engine.prefixArgs, 'run', 'test'];
      testDisplay = [vpCmd, 'run', 'test'];
    } else if (
      fs.existsSync(path.join(cwd, 'vitest.config.ts')) ||
      fs.existsSync(path.join(cwd, 'vitest.config.js')) ||
      fs.existsSync(path.join(cwd, 'vite.config.ts'))
    ) {
      testBin = engine.bin;
      testArgs = [...engine.prefixArgs, 'test', '--run'];
      testDisplay = [vpCmd, 'test', '--run'];
    } else if (fs.existsSync(path.join(cwd, 'node_modules/.bin/vitest'))) {
      testBin = './node_modules/.bin/vitest';
      testArgs = ['run'];
      testDisplay = ['./node_modules/.bin/vitest', 'run'];
    }

    if (testBin) {
      if (scopeDir) {
        if (scopeDir.includes(',')) {
          log(
            `ℹ️  Multi-scope feature ('${scopeDir}'): running the full test suite (no path filter)`
          );
        } else {
          log(`ℹ️  Scoped regression check active: filtering test execution to '${scopeDir}'`);
          testArgs.push(scopeDir);
          testDisplay.push(scopeDir);
        }
      }
      log(`✓ Test runner detected: ${testDisplay.join(' ')}`);

      const testRun = runToolCapture(testBin, testArgs, {
        cwd,
        env: { ...env, CI: env.CI || '1' },
      });
      testsExecuted = countExecutedTests(testRun.output);

      if (testRun.status !== 0) {
        recordFailure();
        writeEvidence('failed', 'regression_tests');
        emitGateTelemetry('failed', testRun.status);
        log('');
        log(
          `❌ [QUALITY GATE FAILED]: Test suite failed with regressions (exit code: ${testRun.status}).`
        );
        log('Please fix the failing tests before proceeding to the next phase.');
        return 1;
      }

      if (testsExecuted === 0) {
        if (opts.allowNoTests) {
          log(
            '⚠️  [REGRESSION GATE]: zero tests executed; allowed by --allow-no-tests (evidence: skipped).'
          );
          regressionOverride = 'skipped';
        } else {
          recordFailure();
          writeEvidence('failed', 'regression_tests');
          emitGateTelemetry('failed', 1);
          log('');
          log('❌ [QUALITY GATE FAILED]: the test suite executed ZERO tests.');
          log(
            '   A green run with nothing to test proves nothing. Write the co-located tests'
          );
          log('   for the feature before claiming completion.');
          log(
            '   If this project has no test suite by design, a human must opt in with --allow-no-tests.'
          );
          return 1;
        }
      } else if (testsExecuted === 'unknown') {
        recordFailure();
        writeEvidence('failed', 'regression_tests');
        emitGateTelemetry('failed', 1);
        log('');
        log('❌ [QUALITY GATE FAILED]: could not determine how many tests were executed.');
        log('   The gate refuses to treat an unparseable test report as a pass.');
        log(
          '   Use a runner with a standard summary line, or pass --allow-no-tests to opt out explicitly.'
        );
        return 1;
      } else {
        log(`✓ Test suite passed: ${testsExecuted} test(s) executed with zero regressions.`);
      }
    } else {
      log('ℹ️  No test runner or test suite configured.');
      if (opts.allowNoTests) {
        log(
          '⚠️  [REGRESSION GATE]: no test runner found; allowed by --allow-no-tests (evidence: skipped).'
        );
        regressionOverride = 'skipped';
      } else {
        recordFailure();
        writeEvidence('failed', 'regression_tests');
        emitGateTelemetry('failed', 1);
        log('');
        log('❌ [QUALITY GATE FAILED]: no test runner or test suite was found.');
        log(
          '   Install a runner and add tests, or pass --allow-no-tests for a human-approved exemption.'
        );
        return 1;
      }
    }
  } else {
    log('ℹ️  --skip-tests flag specified; skipping regression tests (evidence: skipped).');
  }

  // 8. Build Gate
  if (!opts.skipBuild) {
    log('');
    log('Executing application build and compilation (Build Gate)...');

    let pkgRaw = '';
    const pkgPath = path.join(cwd, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        pkgRaw = fs.readFileSync(pkgPath, 'utf8');
      } catch {
        pkgRaw = '';
      }
    }

    let buildBin = '';
    let buildArgs = [];
    let buildDisplay = '';

    if (/"build"\s*:/.test(pkgRaw)) {
      buildBin = engine.bin;
      buildArgs = [...engine.prefixArgs, 'run', 'build'];
      buildDisplay = `${vpCmd} run build`;
    } else if (
      fs.existsSync(path.join(cwd, 'vite.config.ts')) ||
      fs.existsSync(path.join(cwd, 'vite.config.js'))
    ) {
      if (commandExists('vp', env)) {
        buildBin = 'vp';
        buildArgs = ['build'];
        buildDisplay = 'vp build';
      } else if (fs.existsSync(path.join(cwd, 'node_modules/.bin/vp'))) {
        buildBin = './node_modules/.bin/vp';
        buildArgs = ['build'];
        buildDisplay = './node_modules/.bin/vp build';
      } else if (fs.existsSync(path.join(cwd, 'node_modules/.bin/vite'))) {
        buildBin = './node_modules/.bin/vite';
        buildArgs = ['build'];
        buildDisplay = './node_modules/.bin/vite build';
      }
    }

    if (buildBin) {
      log(`✓ Build tool detected: ${buildDisplay}`);
      const buildRes = runToolCapture(buildBin, buildArgs, { cwd, env });
      if (buildRes.status !== 0) {
        recordFailure();
        writeEvidence('failed', 'build');
        emitGateTelemetry('failed', buildRes.status);
        log('');
        log(
          `❌ [QUALITY GATE FAILED]: Application build / compilation failed with errors (exit code: ${buildRes.status}).`
        );
        log('Please fix bundling, syntax, or module resolution errors before proceeding.');
        return 1;
      }
      log('✓ Application compiled and built successfully with zero errors.');
    } else {
      log('ℹ️  No build script or configuration found; skipping compilation gate.');
    }
  } else {
    log('ℹ️  --skip-build flag specified; skipping application build.');
  }

  recordSuccess();
  writeEvidence('passed');
  emitGateTelemetry('passed', 0);

  log('');
  log('✅ [QUALITY GATE PASSED]: All deterministic quality checks passed.');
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
  process.exit(runQualityGate(process.argv.slice(2)));
}
