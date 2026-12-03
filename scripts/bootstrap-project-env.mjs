#!/usr/bin/env node
/**
 * bootstrap-project-env.mjs — Deterministic, idempotent project bootstrap.
 *
 * Ensures:
 *   1. `.git` repository ownership + `.gitignore` hygiene + baseline commit.
 *   2. Profile-tailored `AGENTS.md` and Playwright design audit assets (`has_ui != false`).
 *   3. Baseline `package.json` reconciliation (in-process) and `vp fmt` on protected configs.
 *   4. Tooling baseline commit excluding machine-local `.specify` runtime state.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { commandExists, detectFramework, resolveActiveFeatureDir } from './gate-shared.mjs';
import {
  reconcile,
  readTemplate,
  detectRuntimeKind,
} from './reconcile-package-manifest.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: bootstrap-project-env.sh [options]

Idempotent environment bootstrap for the quality gates.

Options:
  --help               Show this help message
  --root=<path>        Project root (default: current working directory)
  --designs-dir=<path> Feature designs directory (default: newest specs/*/designs)
  --no-git             Do not initialize a git repository
  --no-templates       Do not materialize Playwright/design-audit templates
  --allow-toolchain-downgrade
                       Move vite back to the bundle pin even when the project
                       already runs a newer core (default: keep the newer one)
  --quiet              Only print actions, not the summary

What it does:
  1. Creates a .git repository when the project root has none, and records a
     baseline commit so diff-based gates have a HEAD to compare against.
  2. Ensures node_modules/, dist/, .specify/workflows/runs/ and
     .specify/telemetry.jsonl are git-ignored before the baseline commit.
  3. Copies the Playwright design config and design-audit spec from
     .specify/templates/ so the visual gate can actually run.

Exit Codes:
  0  Bootstrap completed (with or without actions)
`;

const IGNORE_ENTRIES = [
  'node_modules/',
  'dist/',
  '.specify/workflows/runs/',
  '.specify/telemetry.jsonl',
  '.specify/.repair-loop/',
  '.specify/.gate-cache/',
  '.specify/.active-feature',
  '.specify/.pre-specify-specs.json',
  '.specify/.circuit-breaker-state',
  'tests/design/__snapshots__/',
];

const SPECIFY_STATE_EXCLUDES = [
  ':(exclude).specify/.repair-loop',
  ':(exclude).specify/.repair-loop/**',
  ':(exclude).specify/.gate-cache',
  ':(exclude).specify/.gate-cache/**',
  ':(exclude).specify/.active-feature',
  ':(exclude).specify/.pre-specify-specs.json',
  ':(exclude).specify/.circuit-breaker-state',
  ':(exclude).specify/telemetry.jsonl',
  ':(exclude).specify/workflows/runs',
  ':(exclude).specify/workflows/runs/**',
];

const BOOTSTRAP_OWNED_PATHS = [
  'AGENTS.md',
  'playwright.design.config.ts',
  'tests/design',
  'vite.config.ts',
  'vitest.config.ts',
];

function normalizeBoolText(raw) {
  if (!raw) return '';
  const lower = String(raw).trim().toLowerCase();
  if (['false', '0', 'no'].includes(lower)) return 'false';
  if (['true', '1', 'yes'].includes(lower)) return 'true';
  return raw;
}

function listUntrackedFiles(root, env) {
  const res = spawnSync(
    'git',
    ['-C', root, 'status', '--porcelain', '--untracked-files=all', '--', '.'],
    { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith('?? '))
    .map((line) => line.slice(3));
}

export function runBootstrapProjectEnv(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let root = cwd;
  let designsDir = '';
  let doGit = true;
  let doTemplates = true;
  let allowToolchainDowngrade = false;
  let quiet = false;
  let profile = '';
  let hasUiRaw = '';

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--root=')) root = arg.slice('--root='.length);
    else if (arg.startsWith('--designs-dir=')) designsDir = arg.slice('--designs-dir='.length);
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length);
    else if (arg.startsWith('--has-ui=')) hasUiRaw = arg.slice('--has-ui='.length);
    else if (arg === '--no-git') doGit = false;
    else if (arg === '--no-templates') doTemplates = false;
    else if (arg === '--allow-toolchain-downgrade') allowToolchainDowngrade = true;
    else if (arg === '--quiet') quiet = true;
  }

  const hasUi = normalizeBoolText(hasUiRaw);
  const absRoot = path.isAbsolute(root) ? root : path.resolve(cwd, root);

  if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
    log(`❌ [BOOTSTRAP ERROR]: project root does not exist: ${root}`);
    return 2;
  }

  log('======================================================================');
  log('[BOOTSTRAP] Deterministic project environment');
  log('======================================================================');
  log(`   Root: ${root}`);

  let actions = 0;

  if (
    !fs.existsSync(path.join(absRoot, 'package.json')) &&
    !fs.existsSync(path.join(absRoot, '.specify'))
  ) {
    log(
      `⚠️  [BOOTSTRAP WARNING]: ${root} does not look like a project root (no package.json, no .specify/).`
    );
    log(
      '    Nothing will be bootstrapped. Run this from the project root or pass --root=<path>.'
    );
  }

  const touchedPaths = [];
  const markTouched = (relPath) => {
    if (relPath && !touchedPaths.includes(relPath)) {
      touchedPaths.push(relPath);
    }
  };

  const hasGitBin = Boolean(commandExists('git', env));
  const runStartUntracked = new Set(
    hasGitBin && fs.existsSync(path.join(absRoot, '.git'))
      ? listUntrackedFiles(absRoot, env)
      : []
  );

  // 1. Git ownership + baseline commit
  if (doGit && hasGitBin) {
    if (!fs.existsSync(path.join(absRoot, '.git'))) {
      const initRes = spawnSync('git', ['-C', absRoot, 'init', '-q'], {
        env,
        stdio: 'ignore',
      });
      if (initRes.status === 0) {
        log(`✓ Initialized git repository at ${root}`);
        actions += 1;
      } else {
        log(`⚠️  [BOOTSTRAP WARNING]: could not initialize git repository at ${root}.`);
      }
    }

    if (fs.existsSync(path.join(absRoot, '.git'))) {
      const gitignorePath = path.join(absRoot, '.gitignore');
      for (const entry of IGNORE_ENTRIES) {
        if (!fs.existsSync(gitignorePath)) {
          fs.writeFileSync(gitignorePath, `${entry}\n`, 'utf8');
          log(`✓ Created .gitignore with ${entry}`);
          actions += 1;
        } else {
          const currentLines = fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/);
          if (!currentLines.includes(entry)) {
            const raw = fs.readFileSync(gitignorePath, 'utf8');
            const prefix = raw.length > 0 && !raw.endsWith('\n') ? '\n' : '';
            fs.appendFileSync(gitignorePath, `${prefix}${entry}\n`, 'utf8');
            log(`✓ Added ${entry} to .gitignore`);
            actions += 1;
          }
        }
      }

      const headProbe = spawnSync('git', ['-C', absRoot, 'rev-parse', '--verify', 'HEAD'], {
        env,
        stdio: 'ignore',
      });
      if (headProbe.status !== 0) {
        spawnSync('git', ['-C', absRoot, 'add', '-A'], { env, stdio: 'ignore' });
        const commitRes = spawnSync(
          'git',
          [
            '-C',
            absRoot,
            '-c',
            'user.name=spec-kit bootstrap',
            '-c',
            'user.email=spec-kit@localhost',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'chore: baseline snapshot before spec-driven implementation',
          ],
          { env, stdio: 'ignore' }
        );
        if (commitRes.status === 0) {
          log('✓ Recorded baseline commit (diff-based gates now have a HEAD)');
          actions += 1;
        } else {
          log(
            '⚠️  [BOOTSTRAP WARNING]: could not record a baseline commit; diff-based gates may be blind.'
          );
        }
      }
    }
  }

  const templatesDir = path.join(absRoot, '.specify/templates');
  const resolveTemplate = (name) => {
    const exact = path.join(templatesDir, name);
    if (fs.existsSync(exact) && fs.statSync(exact).isFile()) return exact;
    const suffixed = path.join(templatesDir, `${name}.tmpl`);
    if (fs.existsSync(suffixed) && fs.statSync(suffixed).isFile()) return suffixed;
    return '';
  };

  let resolvedProfile = profile;
  if (!resolvedProfile && hasUi === 'false') {
    resolvedProfile = 'api';
  }

  // 2. Template assets (AGENTS.md & Playwright design assets)
  if (doTemplates) {
    const agentsTmplName = resolvedProfile ? `AGENTS.${resolvedProfile}.md` : 'AGENTS.md';
    const agentsDest = path.join(absRoot, 'AGENTS.md');
    if (!fs.existsSync(agentsDest)) {
      const specificSrc = resolveTemplate(agentsTmplName);
      const fallbackSrc = specificSrc ? '' : resolveTemplate('AGENTS.md');
      if (specificSrc) {
        fs.copyFileSync(specificSrc, agentsDest);
        markTouched('AGENTS.md');
        log(
          `✓ Materialized AGENTS.md (${resolvedProfile || 'default'} profile) from ${path.basename(specificSrc)}`
        );
        actions += 1;
      } else if (fallbackSrc) {
        fs.copyFileSync(fallbackSrc, agentsDest);
        markTouched('AGENTS.md');
        log(`✓ Materialized AGENTS.md from ${path.basename(fallbackSrc)}`);
        actions += 1;
      }
    }

    if (hasUi === 'false') {
      if (!quiet) {
        log('ℹ️  Non-UI feature/project (has-ui=false); skipping Playwright asset materialization.');
      }
    } else {
      let resolvedDesignsDir = designsDir
        ? path.isAbsolute(designsDir)
          ? designsDir
          : path.join(cwd, designsDir)
        : '';

      if (!resolvedDesignsDir && fs.existsSync(path.join(absRoot, 'specs'))) {
        const activeFeat = resolveActiveFeatureDir(absRoot, '', env, { allowAmbiguous: true });
        if (activeFeat) {
          const activeDesigns = path.join(absRoot, activeFeat, 'designs');
          if (fs.existsSync(activeDesigns) && fs.statSync(activeDesigns).isDirectory()) {
            resolvedDesignsDir = activeDesigns;
          }
        }
      }

      if (!resolvedDesignsDir && fs.existsSync(path.join(absRoot, 'specs'))) {
        try {
          const candidates = fs
            .readdirSync(path.join(absRoot, 'specs'), { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => path.join(absRoot, 'specs', e.name, 'designs'))
            .filter((d) => fs.existsSync(d) && fs.statSync(d).isDirectory())
            .sort()
            .reverse();
          resolvedDesignsDir = candidates[0] || '';
        } catch {
          resolvedDesignsDir = '';
        }
      }

      if (resolvedDesignsDir && fs.existsSync(resolvedDesignsDir)) {
        const pwConfigDest = path.join(absRoot, 'playwright.design.config.ts');
        if (!fs.existsSync(pwConfigDest)) {
          const configSrc = resolveTemplate('playwright.design.config.ts');
          if (configSrc) {
            fs.copyFileSync(configSrc, pwConfigDest);
            markTouched('playwright.design.config.ts');
            log(`✓ Materialized playwright.design.config.ts from ${path.basename(configSrc)}`);
            actions += 1;
          } else {
            log(
              `⚠️  [BOOTSTRAP WARNING]: no Playwright design config template found in ${root}/.specify/templates.`
            );
          }
        }

        const specDest = path.join(absRoot, 'tests/design/design-audit.spec.ts');
        if (!fs.existsSync(specDest)) {
          const specSrc = resolveTemplate('design-audit.spec.ts');
          if (specSrc) {
            fs.mkdirSync(path.join(absRoot, 'tests/design'), { recursive: true });
            fs.copyFileSync(specSrc, specDest);
            markTouched('tests/design/design-audit.spec.ts');
            log(`✓ Materialized tests/design/design-audit.spec.ts from ${path.basename(specSrc)}`);
            actions += 1;
          } else {
            log(
              `⚠️  [BOOTSTRAP WARNING]: no design-audit spec template found in ${root}/.specify/templates.`
            );
          }
        }
      } else if (!quiet) {
        log('ℹ️  No designs directory found; skipping Playwright asset materialization.');
      }
    }
  }

  // 3. Baseline package.json reconciliation
  let pkgSeeded = false;
  const pkgPath = path.join(absRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    const pkgTmpl = resolveTemplate('package.json');
    if (pkgTmpl) {
      fs.copyFileSync(pkgTmpl, pkgPath);
      pkgSeeded = true;
      log(`✓ Materialized starter package.json from ${path.basename(pkgTmpl)}`);
      actions += 1;
    }
  }

  let toolchainTmpl = '';
  for (const candidate of [
    path.join(absRoot, '.specify/templates/package.json.tmpl'),
    path.join(absRoot, '.specify/templates/package.json'),
  ]) {
    if (fs.existsSync(candidate)) {
      toolchainTmpl = candidate;
      break;
    }
  }

  const bootstrapFramework = detectFramework(absRoot);
  if (fs.existsSync(pkgPath)) {
    const reconcilerPath = path.join(scriptDir, 'reconcile-package-manifest.mjs');
    if (fs.existsSync(reconcilerPath)) {
      let parsedPkg = null;
      try {
        parsedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      } catch {
        log(
          '⚠️  [BOOTSTRAP WARNING]: package.json is not valid JSON; scripts and dependencies were left untouched.'
        );
      }
      if (parsedPkg) {
        const designScript = hasUi !== 'false';
        const recResult = reconcile(parsedPkg, {
          profile: resolvedProfile,
          framework: bootstrapFramework,
          template: readTemplate(toolchainTmpl),
          designScript,
          playwrightDeps: designScript,
          seed: pkgSeeded,
          allowToolchainDowngrade,
          projectRoot: absRoot,
          runtimeKind: detectRuntimeKind(absRoot, ''),
        });
        if (recResult.changed) {
          fs.writeFileSync(
            pkgPath,
            `${JSON.stringify(recResult.manifest, null, 2)}\n`,
            'utf8'
          );
          log('✓ Ensured baseline scripts and toolchain dependencies in package.json');
          for (const note of recResult.notes) {
            if (note) log(`  ${note}`);
          }
          actions += 1;
        }
      }
    } else {
      log(`⚠️  [BOOTSTRAP WARNING]: ${reconcilerPath} not found; package.json was not reconciled.`);
    }
  }

  // 3c. Format protected gate configs when `vp` is on PATH
  if (commandExists('vp', env)) {
    const formatted = [];
    for (const gateConfig of ['vite.config.ts', 'vitest.config.ts', 'playwright.design.config.ts']) {
      if (fs.existsSync(path.join(absRoot, gateConfig))) {
        const fmtRes = spawnSync('vp', ['fmt', gateConfig], {
          cwd: absRoot,
          env,
          stdio: 'ignore',
        });
        if (fmtRes.status === 0) {
          formatted.push(gateConfig);
          markTouched(gateConfig);
        }
      }
    }
    if (formatted.length > 0 && !quiet) {
      log(`✓ Formatted the protected gate config(s): ${formatted.join(' ')}`);
    }
  }

  // 4. Commit untracked tooling baseline if repo already has HEAD
  if (doGit && hasGitBin && fs.existsSync(path.join(absRoot, '.git'))) {
    const headProbe = spawnSync('git', ['-C', absRoot, 'rev-parse', '--verify', 'HEAD'], {
      env,
      stdio: 'ignore',
    });
    if (headProbe.status === 0) {
      const sharedRes = spawnSync(
        'git',
        [
          '-C',
          absRoot,
          'status',
          '--porcelain',
          '--',
          '.specify',
          'vite.config.ts',
          'vitest.config.ts',
          ...SPECIFY_STATE_EXCLUDES,
        ],
        { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const sharedToolingDirty = Boolean(sharedRes.stdout && sharedRes.stdout.trim());

      let untrackedMaterialized = false;
      for (const owned of BOOTSTRAP_OWNED_PATHS) {
        const ownedRes = spawnSync(
          'git',
          ['-C', absRoot, 'status', '--porcelain', '--', owned],
          { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }
        );
        if (ownedRes.stdout && /^(\?\?)/m.test(ownedRes.stdout)) {
          untrackedMaterialized = true;
        }
      }

      const newPaths = listUntrackedFiles(absRoot, env).filter(
        (created) =>
          created &&
          created !== '.gitignore' &&
          !created.startsWith('.specify/') &&
          !runStartUntracked.has(created)
      );

      if (
        sharedToolingDirty ||
        untrackedMaterialized ||
        touchedPaths.length > 0 ||
        newPaths.length > 0
      ) {
        spawnSync(
          'git',
          ['-C', absRoot, 'add', '.specify', ...SPECIFY_STATE_EXCLUDES],
          { env, stdio: 'ignore' }
        );
        for (const touched of touchedPaths) {
          spawnSync('git', ['-C', absRoot, 'add', '--', touched], { env, stdio: 'ignore' });
        }
        for (const owned of ['.gitignore', ...BOOTSTRAP_OWNED_PATHS]) {
          if (fs.existsSync(path.join(absRoot, owned))) {
            spawnSync('git', ['-C', absRoot, 'add', '--', owned], { env, stdio: 'ignore' });
          }
        }
        for (const created of newPaths) {
          spawnSync('git', ['-C', absRoot, 'add', '--', created], { env, stdio: 'ignore' });
        }

        const commitRes = spawnSync(
          'git',
          [
            '-C',
            absRoot,
            '-c',
            'user.name=spec-kit bootstrap',
            '-c',
            'user.email=spec-kit@localhost',
            'commit',
            '-q',
            '-m',
            'chore: baseline specify tooling snapshot',
          ],
          { env, stdio: 'ignore' }
        );
        if (commitRes.status === 0) {
          log(
            '✓ Committed baseline specify tooling (diff-based gates now see a clean tooling baseline)'
          );
          actions += 1;
        } else {
          log('⚠️  [BOOTSTRAP WARNING]: could not record the tooling baseline commit.');
          log(
            '    A dirty protected file makes the next gate report a blast-radius violation.'
          );
        }
      }

      const leftoverRes = spawnSync(
        'git',
        [
          '-C',
          absRoot,
          'status',
          '--porcelain',
          '--untracked-files=all',
          '--',
          ...BOOTSTRAP_OWNED_PATHS,
          ...touchedPaths,
          ...newPaths,
          ...SPECIFY_STATE_EXCLUDES,
        ],
        { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const leftover = String(leftoverRes.stdout || '').replace(/\r?\n$/, '');
      if (leftover) {
        log("⚠️  [BOOTSTRAP WARNING]: bootstrap's own output is still uncommitted:");
        for (const line of leftover.split(/\r?\n/)) {
          log(`   ${line}`);
        }
        log('    The next gate may report these as protected-file modifications.');
        log('    Commit them (or delete them) before running the workflow.');
      }
    }
  }

  log('');
  if (actions === 0) {
    log('✓ [BOOTSTRAP] Nothing to do; the environment is already in place.');
  } else {
    log(`✅ [BOOTSTRAP] Applied ${actions} deterministic fix(es).`);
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
  process.exit(runBootstrapProjectEnv(process.argv.slice(2)));
}
