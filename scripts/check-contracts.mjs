#!/usr/bin/env node
/**
 * check-contracts.mjs — Route & Component Contract Integrity Gate.
 *
 * Validates:
 *   1. `routes-manifest.json` structure, route definitions, selectors, viewports & fixtures.
 *   2. Ghost selector detection across `src/` (or `--scope`) when `--require-ui` is active.
 *   3. Orphan UI component detection (`--check-orphans`) and Atomic Design (`--check-atomic`).
 *   4. Ghost CSS class check delegation (`check-ghost-classes.sh`).
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveProjectRoot,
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
import { runCheckGhostClasses } from './check-ghost-classes.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: check-contracts.sh [options]

Deterministic Contract Integrity Gate for Stitch routes and UI components.

Options:
  --help                    Show this help message
  --feature-dir=<path>      Path to feature directory (e.g. specs/001-feature)
  --manifest=<path>         Direct path to routes-manifest.json
  --check-orphans           Scan for unimported/orphan UI components in src/
                            (implied by --require-ui)
  --check-atomic            Enforce Atomic Design (strictly max 1 component per file)
  --require-ui              Fail if routes-manifest.json is missing (do not skip)
  --evidence-dir=<path>     Directory to write machine evidence JSON (default: <feature-dir>/evidence)
  --scope=<path>            Feature slice to audit (default: src). Propagated to
                            check-ghost-classes.sh and orphan/atomic scans
  --dry-run                 Simulate validation without failing
  --no-cache                Bypass tree-fingerprint gate cache and force full re-execution

Exit Codes:
  0                         All route and component contracts are valid
  1                         Contract violations, missing fixtures, orphan components, or missing manifest when required
  2                         Missing tools or invalid manifest JSON
`;

const DEFAULT_SCAN_ROOTS = ['src', 'app', 'pages'];
const DEFAULT_CONSUMER_ROOTS = ['src', 'app', 'pages', 'components', 'hooks', 'lib'];
const FRAMEWORK_ENTRY_BASENAMES = [
  'main',
  'index',
  'App',
  'routes',
  'router',
  'page',
  'layout',
  'loading',
  'error',
  'not-found',
  'template',
  'default',
  '_app',
  '_document',
];
const WALK_SKIP_DIRS = [
  'node_modules',
  'dist',
  'build',
  '.git',
  '.next',
  '.output',
  '.specify',
];

function resolveScanScopes(cwd, scopeDir) {
  const toScope = (rel) => ({
    rel,
    abs: path.isAbsolute(rel) ? rel : path.join(cwd, rel),
  });

  if (scopeDir) {
    const entries = scopeDir
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const scopes = entries.map(toScope);
    const validScopes = scopes.filter((s) => fs.existsSync(s.abs));
    return validScopes.length > 0 ? validScopes : scopes;
  }

  const existingDefaults = DEFAULT_SCAN_ROOTS.map(toScope).filter((s) => fs.existsSync(s.abs));
  return existingDefaults.length > 0 ? existingDefaults : [toScope('src')];
}

export function runCheckContracts(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
    errLog = (line) => console.error(line),
  } = {}
) {
  let featureDir = '';
  let manifestFile = '';
  let checkOrphans = false;
  let checkAtomic = false;
  let requireUi = false;
  let evidenceDir = '';
  let dryRun = false;
  let noCache = isNoCacheRequested(argv, env);
  let scopeDir = '';

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--manifest=')) manifestFile = arg.slice('--manifest='.length);
    else if (arg === '--check-orphans') checkOrphans = true;
    else if (arg === '--check-atomic') checkAtomic = true;
    else if (arg === '--require-ui') requireUi = true;
    else if (arg.startsWith('--evidence-dir=')) {
      evidenceDir = arg.slice('--evidence-dir='.length);
    } else if (arg.startsWith('--scope=')) scopeDir = arg.slice('--scope='.length);
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--no-cache') noCache = true;
  }

  if (!requireUi && (env.SPECIFY_HAS_UI === 'true' || env.SPECIFY_HAS_UI === '1')) {
    requireUi = true;
  }
  if (!featureDir && env.SPECIFY_FEATURE_DIR) {
    featureDir = env.SPECIFY_FEATURE_DIR;
  }
  if (requireUi) {
    checkOrphans = true;
  }
  if (!featureDir && !manifestFile) {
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
  if (!manifestFile && featureDir) {
    manifestFile = `${featureDir}/designs/routes-manifest.json`;
  }
  if (!evidenceDir && featureDir) {
    const absFeature = path.isAbsolute(featureDir) ? featureDir : path.join(cwd, featureDir);
    if (fs.existsSync(absFeature) && fs.statSync(absFeature).isDirectory()) {
      evidenceDir = `${featureDir}/evidence`;
    }
  }

  const startTimeMs = Date.now();
  const absManifest = manifestFile
    ? path.isAbsolute(manifestFile)
      ? manifestFile
      : path.join(cwd, manifestFile)
    : '';

  const emitGateTelemetry = (status, code) => {
    const durMs = Math.max(0, Date.now() - startTimeMs);
    const args = [
      '--gate=check-contracts',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (scopeDir) args.push(`--scope=${scopeDir}`);
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/contracts.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const projectRoot = resolveProjectRoot(cwd);
  const getCacheParams = () => ({
    featureDir,
    manifestFile,
    scopeDir,
    checkOrphans,
    checkAtomic,
    requireUi,
  });

  const writeEvidence = (status) => {
    if (!evidenceDir) return;
    let screenCount = 0;
    try {
      if (absManifest && fs.existsSync(absManifest)) {
        const m = JSON.parse(fs.readFileSync(absManifest, 'utf8'));
        if (Array.isArray(m.screens)) screenCount = m.screens.length;
      }
    } catch {
      screenCount = 0;
    }

    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, 'contracts.json')
      : path.join(cwd, evidenceDir, 'contracts.json');

    const finalFp = computeTreeFingerprint(projectRoot, env);

    const written = writeEvidenceWithHistory(
      outPath,
      {
        gate: 'check-contracts',
        status,
        ...(status === 'skipped' ? { reason: 'no_ui_declared' } : {}),
        ...(manifestFile ? { manifest_file: manifestFile } : {}),
        screens_count: screenCount,
        ...(featureDir ? { feature_dir: featureDir } : {}),
        ...(scopeDir ? { scope: scopeDir } : {}),
        ...(finalFp ? { tree_fingerprint: finalFp } : {}),
        cached: false,
        evidence_type: 'routes_and_component_contracts',
      },
      ['timestamp', 'previous_status']
    );

    if (status === 'passed' && !dryRun && finalFp) {
      writeGateCache({
        projectRoot,
        gate: 'check-contracts',
        treeFingerprint: finalFp,
        params: getCacheParams(),
        payload: written,
      });
    } else if (status === 'failed') {
      clearGateCache(projectRoot, 'check-contracts');
    }
  };

  log('======================================================================');
  log('[CONTRACT GATE] Starting Route & Component Contract Integrity Check');
  log('======================================================================');

  if (!dryRun && evidenceDir) {
    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, 'contracts.json')
      : path.join(cwd, evidenceDir, 'contracts.json');
    const currentFp = computeTreeFingerprint(projectRoot, env);
    const cachedPayload = readGateCache({
      projectRoot,
      gate: 'check-contracts',
      treeFingerprint: currentFp,
      params: getCacheParams(),
      evidencePath: outPath,
      noCache,
      env,
    });
    if (cachedPayload) {
      writeEvidenceWithHistory(
        outPath,
        { ...cachedPayload, tree_fingerprint: currentFp, cached: true },
        ['timestamp', 'previous_status']
      );
      emitGateTelemetry('passed', 0);
      log(
        `⚡ [CONTRACT GATE CACHE HIT]: Working tree & flags unchanged (${currentFp.slice(0, 12)}). Reusing verified pass (pass --no-cache to force re-run).`
      );
      log('\n✅ [CONTRACT GATE PASSED]: Route and component contracts are strictly satisfied.');
      return 0;
    }
  }

  if (!absManifest || !fs.existsSync(absManifest)) {
    if (requireUi) {
      log(
        '❌ [CONTRACT GATE FAILED]: UI contracts are required (--require-ui or SPECIFY_HAS_UI=true),'
      );
      log(`   but routes-manifest.json does not exist: '${manifestFile || 'none'}'.`);
      log('   Every feature with UI must declare a valid routes-manifest.json.');
      emitGateTelemetry('failed', 1);
      writeEvidence('failed');
      return 1;
    }
    log(`ℹ️  No routes-manifest.json found (${manifestFile || 'none'}).`);
    log('ℹ️  Skipping contract verification (no UI routes declared).');
    writeEvidence('skipped');
    emitGateTelemetry('skipped', 0);
    return 0;
  }

  log(`✓ Manifest detected: ${manifestFile}`);

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(absManifest, 'utf8'));
  } catch (err) {
    errLog(`❌ [CONTRACT GATE ERROR]: Invalid JSON in ${manifestFile}: ${err.message}`);
    emitGateTelemetry('failed', 2);
    writeEvidence('failed');
    return 2;
  }

  const scanScopes = resolveScanScopes(cwd, scopeDir);
  const scanScopeLabel = scanScopes.map((s) => s.rel).join(',');

  let violations = 0;
  const reportError = (msg) => {
    errLog(`❌ [CONTRACT VIOLATION]: ${msg}`);
    violations += 1;
  };

  if (!manifest || !Array.isArray(manifest.screens)) {
    reportError("routes-manifest.json must declare a top-level 'screens' array.");
  } else if (manifest.screens.length === 0) {
    reportError("routes-manifest.json 'screens' array must not be empty.");
  } else {
    const manifestDir = path.dirname(absManifest);

    manifest.screens.forEach((screen, index) => {
      const screenLabel = screen.id || `screen[${index}]`;
      if (!screen.id || typeof screen.id !== 'string') {
        reportError(`Screen at index ${index} must have a non-empty string 'id'.`);
      }
      if (!screen.route || typeof screen.route !== 'string' || !screen.route.startsWith('/')) {
        reportError(
          `Screen '${screenLabel}' route must be a valid path starting with '/' (got: '${screen.route}').`
        );
      }
      if (!screen.selector || typeof screen.selector !== 'string') {
        reportError(`Screen '${screenLabel}' must declare a DOM 'selector' string.`);
      }
      if (screen.viewport) {
        if (
          typeof screen.viewport.width !== 'number' ||
          screen.viewport.width <= 0 ||
          typeof screen.viewport.height !== 'number' ||
          screen.viewport.height <= 0
        ) {
          reportError(
            `Screen '${screenLabel}' viewport must contain positive numeric 'width' and 'height'.`
          );
        }
      }
      if (screen.fixtures && typeof screen.fixtures === 'object') {
        for (const [endpoint, fixtureRelPath] of Object.entries(screen.fixtures)) {
          const candidate1 = path.resolve(manifestDir, String(fixtureRelPath));
          const candidate2 = path.resolve(cwd, String(fixtureRelPath));
          if (!fs.existsSync(candidate1) && !fs.existsSync(candidate2)) {
            reportError(
              `Screen '${screenLabel}' declares fixture for '${endpoint}' but file does not exist: '${fixtureRelPath}'.`
            );
          }
        }
      }
    });

    log(`✓ Validated ${manifest.screens.length} screen definition(s) in manifest.`);

    if (requireUi) {
      const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const collectSources = (rootAbs) => {
        const files = [];
        if (!fs.existsSync(rootAbs)) return files;
        const walk = (dir) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              if (
                ![...WALK_SKIP_DIRS, '__tests__', 'tests', 'designs'].includes(entry.name)
              ) {
                walk(full);
              }
            } else if (entry.isFile() && /\.(tsx?|jsx?|html)$/.test(entry.name)) {
              files.push(fs.readFileSync(full, 'utf8'));
            }
          }
        };
        walk(rootAbs);
        return files;
      };

      const sourceText = scanScopes.flatMap((s) => collectSources(s.abs)).join('\n');
      if (sourceText.trim().length === 0) {
        reportError(
          `UI contracts are required, but no renderable source files were found in '${scanScopeLabel}'. A manifest without components proves nothing.`
        );
      } else {
        const selectorExists = (selector) => {
          const testId = /\[data-testid\s*=\s*["']?([^"'\]]+?)["']?\s*\]/.exec(selector);
          if (testId) {
            return new RegExp(`data-testid\\s*=\\s*["'\`]${escapeRe(testId[1])}["'\`]`).test(
              sourceText
            );
          }
          const id = /^#([A-Za-z0-9_-]+)$/.exec(selector.trim());
          if (id) {
            return new RegExp(`id\\s*=\\s*["'\`]${escapeRe(id[1])}["'\`]`).test(sourceText);
          }
          const cls = /^\.([A-Za-z0-9_-]+)$/.exec(selector.trim());
          if (cls) {
            return new RegExp(
              `(?:class(Name)?\\s*=\\s*["'\`][^"'\`]*\\b${escapeRe(cls[1])}\\b)`
            ).test(sourceText);
          }
          const tag = /^([a-zA-Z][A-Za-z0-9]*)$/.exec(selector.trim());
          if (tag) {
            return new RegExp(`<${escapeRe(tag[1])}[\\s>/]`, 'i').test(sourceText);
          }
          return true;
        };

        manifest.screens.forEach((screen) => {
          if (!screen.selector || typeof screen.selector !== 'string') return;
          if (!selectorExists(screen.selector)) {
            reportError(
              `Ghost selector: screen '${screen.id || '?'}' declares '${screen.selector}', but it does not exist in '${scanScopeLabel}'.`
            );
          }
        });

        if (violations === 0) {
          log(`✓ All declared selectors exist in '${scanScopeLabel}'.`);
        }
      }
    }
  }

  const hasExistingScanScope = scanScopes.some((s) => fs.existsSync(s.abs));

  // 2. Orphan UI component scan
  if (checkOrphans && hasExistingScanScope) {
    log(`Scanning '${scanScopeLabel}' for orphan UI components...`);
    const componentFiles = [];
    const seenComponents = new Set();
    const collectTsx = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (![...WALK_SKIP_DIRS, '__tests__', 'tests'].includes(entry.name)) {
            collectTsx(fullPath);
          }
        } else if (
          entry.isFile() &&
          (entry.name.endsWith('.tsx') || entry.name.endsWith('.jsx'))
        ) {
          const base = path.basename(entry.name, path.extname(entry.name));
          if (
            !FRAMEWORK_ENTRY_BASENAMES.includes(base) &&
            !entry.name.includes('.test.') &&
            !entry.name.includes('.spec.') &&
            !seenComponents.has(fullPath)
          ) {
            seenComponents.add(fullPath);
            componentFiles.push({
              fullPath,
              baseName: base,
              relativePath: path.relative(cwd, fullPath).replace(/\\/g, '/'),
            });
          }
        }
      }
    };
    for (const scope of scanScopes) collectTsx(scope.abs);

    const allConsumerContent = [];
    const seenConsumers = new Set();
    const collectContent = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!WALK_SKIP_DIRS.includes(entry.name)) {
            collectContent(fullPath);
          }
        } else if (
          entry.isFile() &&
          /\.(tsx?|jsx?|mjs|cjs)$/.test(entry.name) &&
          !seenConsumers.has(fullPath)
        ) {
          seenConsumers.add(fullPath);
          allConsumerContent.push({ path: fullPath, content: fs.readFileSync(fullPath, 'utf8') });
        }
      }
    };
    const consumerRoots = Array.from(
      new Set([
        ...DEFAULT_CONSUMER_ROOTS.map((r) => path.join(cwd, r)),
        ...scanScopes.map((s) => s.abs),
      ])
    );
    for (const root of consumerRoots) collectContent(root);

    for (const comp of componentFiles) {
      const imported = allConsumerContent.some(
        (file) => file.path !== comp.fullPath && file.content.includes(comp.baseName)
      );
      if (!imported) {
        reportError(
          `Orphan UI component detected: '${comp.relativePath}' is never imported or consumed in the application.`
        );
      }
    }
  }

  // 3. Atomic Design scan (max 1 component per file)
  if (checkAtomic && hasExistingScanScope) {
    log(`Scanning '${scanScopeLabel}' for Atomic Design (multi-component per file) violations...`);
    const allComponentFiles = [];
    const seenAtomicFiles = new Set();
    const collectTsxFiles = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (![...WALK_SKIP_DIRS, '__tests__', 'tests'].includes(entry.name)) {
            collectTsxFiles(fullPath);
          }
        } else if (
          entry.isFile() &&
          (entry.name.endsWith('.tsx') || entry.name.endsWith('.jsx'))
        ) {
          if (
            !entry.name.includes('.test.') &&
            !entry.name.includes('.spec.') &&
            !seenAtomicFiles.has(fullPath)
          ) {
            seenAtomicFiles.add(fullPath);
            allComponentFiles.push({
              fullPath,
              relativePath: path.relative(cwd, fullPath).replace(/\\/g, '/'),
            });
          }
        }
      }
    };
    for (const scope of scanScopes) collectTsxFiles(scope.abs);

    const componentDeclRegex =
      /(?:export\s+(?:default\s+)?)?(?:function\s+([A-Z][A-Za-z0-9_]*)\s*\(|(?:const|let|var)\s+([A-Z][A-Za-z0-9_]*)\s*(?::\s*[^=]+)?\s*=\s*(?:\([^)]*\)|[A-Za-z0-9_]+)\s*=>)/g;

    for (const fileObj of allComponentFiles) {
      const content = fs.readFileSync(fileObj.fullPath, 'utf8');
      if (!/<[a-zA-Z0-9_.]+/g.test(content)) continue;

      const declaredComponents = [];
      let match;
      componentDeclRegex.lastIndex = 0;
      while ((match = componentDeclRegex.exec(content)) !== null) {
        const name = match[1] || match[2];
        if (name && !declaredComponents.includes(name)) {
          declaredComponents.push(name);
        }
      }
      if (declaredComponents.length > 1) {
        reportError(
          `Atomic Design Violation in '${fileObj.relativePath}': Declares ${declaredComponents.length} components (${declaredComponents.join(', ')}). Enforce Atomic Design: exactly 1 component per file.`
        );
      }
    }
  }

  if (violations > 0 && !dryRun) {
    errLog(`\n❌ [CONTRACT GATE FAILED]: ${violations} contract violation(s) detected.`);
    errLog('Please align routes-manifest.json and component contracts before visual testing.');
    emitGateTelemetry('failed', 1);
    writeEvidence('failed');
    return 1;
  }

  if (violations > 0 && dryRun) {
    log(`\n⚠️ [CONTRACT GATE DRY-RUN]: ${violations} violation(s) detected (dry-run mode).`);
  } else {
    log('\n✅ [CONTRACT GATE PASSED]: Route and component contracts are strictly satisfied.');
  }

  // 4. Enforce Ghost Classes Gate
  const ghostScript = path.join(scriptDir, 'check-ghost-classes.sh');
  const ghostModule = path.join(scriptDir, 'check-ghost-classes.mjs');
  if (fs.existsSync(ghostScript)) {
    const ghostArgs = [];
    if (dryRun) ghostArgs.push('--dry-run');
    if (scopeDir) {
      const scopeEntries = scopeDir
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const ghostSrcDir = scopeEntries.join(',');
      ghostArgs.push(`--src-dir=${ghostSrcDir}`);
      if (scopeEntries.length > 1) {
        log(
          `ℹ️  Scoped ghost-classes check active: scanning '${ghostSrcDir}' (hybrid scope)`
        );
      } else {
        log(`ℹ️  Scoped ghost-classes check active: scanning '${ghostSrcDir}' only`);
      }
    }
    let ghostStatus = 0;
    if (fs.existsSync(ghostModule)) {
      ghostStatus = runCheckGhostClasses(ghostArgs, { cwd, log, errLog });
    } else {
      const bashBin =
        process.platform === 'win32' ? commandExists('bash', env) || 'bash' : 'bash';
      ghostStatus = runToolCapture(bashBin, [ghostScript, ...ghostArgs], { cwd, env }).status;
    }
    if (ghostStatus !== 0) {
      emitGateTelemetry('failed', 1);
      writeEvidence('failed');
      return 1;
    }
  }

  writeEvidence('passed');
  emitGateTelemetry('passed', 0);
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
  process.exit(runCheckContracts(process.argv.slice(2)));
}
