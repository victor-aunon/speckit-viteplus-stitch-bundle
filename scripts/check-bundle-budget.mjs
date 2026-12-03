#!/usr/bin/env node
/**
 * check-bundle-budget.mjs — Performance & Production Bundle Size Gate.
 *
 * Enforces:
 *   1. Production build execution (`vp run build` / `vp build` / `npm run build`).
 *   2. Per-chunk JS/CSS/WASM budget (default 250 KB), with legacy `ignoreChunks` globs.
 *   3. Total bundle budget (default 1000 KB), with brownfield baseline/grandfathering.
 *   4. Non-empty JS verification when an application entrypoint exists on disk.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  matchesBashGlob,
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

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: check-bundle-budget.sh [options]

Deterministic Performance & Bundle Size Gate for Vite+ applications.

Options:
  --help                  Show this help message
  --dry-run               Simulate verification without failing on threshold
  --skip-build            Check existing dist directory without running build
  --max-chunk-kb=<N>      Maximum allowed size per chunk in KB (default: 250)
  --max-total-kb=<N>      Maximum allowed total bundle size in KB (default: 1000)
  --dist-dir=<path>       Target distribution directory (default: dist)
  --baseline-total-kb=<N> Known pre-existing total size in KB (grandfathered debt)
  --strict                Always enforce the total budget, even without a baseline
  --feature-dir=<path>    Feature directory (e.g. specs/001-feature)
  --evidence-dir=<path>   Directory to write machine evidence JSON (default: <feature-dir>/evidence)
  --no-cache              Bypass tree-fingerprint gate cache and force full rebuild/check

Environment variables (override defaults, below CLI flags):
  BUNDLE_MAX_CHUNK_KB     Per-chunk budget in KB
  BUNDLE_MAX_TOTAL_KB     Total bundle budget in KB
  BUNDLE_BASELINE_TOTAL_KB Pre-existing total size in KB
  BUNDLE_TOLERANCE_KB     Allowed growth over the baseline in KB (default: 25)
  BUNDLE_IGNORE_CHUNKS    Comma-separated glob patterns of legacy chunks to exempt
  BUNDLE_DIST_DIR         Distribution directory
  BUNDLE_STRICT           "true" to always enforce the total budget
  BUNDLE_BUDGET_CONFIG    Config file path (default: .bundle-budget.json)

Config file (.bundle-budget.json, optional):
  {
    "maxChunkKb": 250,
    "maxTotalKb": 1000,
    "baselineTotalKb": 1450,
    "toleranceKb": 25,
    "ignoreChunks": ["vendor-three-*.js"],
    "strict": false
  }

Exit Codes:
  0                       All bundle assets are within budget
  1                       Bundle size exceeds performance budget
  2                       Build error or missing distribution directory
`;

function collectBundleAssets(rootDir, cwd) {
  const results = [];
  const absRoot = path.isAbsolute(rootDir) ? rootDir : path.join(cwd, rootDir);
  if (!fs.existsSync(absRoot)) return results;

  const walk = (absDir, relDir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absFull = path.join(absDir, entry.name);
      const relFull = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(absFull, relFull);
      } else if (entry.isFile() && /\.(js|css|wasm)$/.test(entry.name)) {
        try {
          const stat = fs.statSync(absFull);
          results.push({ absPath: absFull, relPath: relFull, bytes: stat.size });
        } catch {
          // ignore
        }
      }
    }
  };

  walk(absRoot, rootDir.replace(/\/+$/, ''));
  return results;
}

export function runCheckBundleBudget(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  // Check `--help` early before reading config files
  if (argv.includes('--help')) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  let maxChunkKb = 250;
  let maxTotalKb = 1000;
  let distDir = 'dist';
  let baselineTotalKb = '';
  let toleranceKb = 25;
  let ignoreChunks = '';
  let strict = false;
  let dryRun = false;
  let skipBuild = false;
  let featureDir = '';
  let evidenceDir = '';

  // 1. Optional project config file (lowest precedence)
  const budgetConfigRel = env.BUNDLE_BUDGET_CONFIG || '.bundle-budget.json';
  const budgetConfigPath = path.isAbsolute(budgetConfigRel)
    ? budgetConfigRel
    : path.join(cwd, budgetConfigRel);
  if (fs.existsSync(budgetConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(budgetConfigPath, 'utf8'));
      let loadedAny = false;
      const numeric = (val) =>
        typeof val === 'number' && Number.isFinite(val) && val >= 0
          ? Math.floor(val)
          : null;

      const mc = numeric(cfg.maxChunkKb);
      if (mc !== null) {
        maxChunkKb = mc;
        loadedAny = true;
      }
      const mt = numeric(cfg.maxTotalKb);
      if (mt !== null) {
        maxTotalKb = mt;
        loadedAny = true;
      }
      const bt = numeric(cfg.baselineTotalKb);
      if (bt !== null) {
        baselineTotalKb = String(bt);
        loadedAny = true;
      }
      const tol = numeric(cfg.toleranceKb);
      if (tol !== null) {
        toleranceKb = tol;
        loadedAny = true;
      }
      if (Array.isArray(cfg.ignoreChunks)) {
        const patterns = cfg.ignoreChunks.filter(
          (item) => typeof item === 'string' && item.trim() !== ''
        );
        if (patterns.length > 0) {
          ignoreChunks = patterns.join(',');
          loadedAny = true;
        }
      }
      if (cfg.strict === true) {
        strict = true;
        loadedAny = true;
      }
      if (loadedAny) {
        log(`ℹ️  Loaded bundle budgets from ${budgetConfigRel}`);
      }
    } catch {
      // ignore invalid config JSON, matching existing silent fallback
    }
  }

  // 2. Environment variables (override config)
  if (env.BUNDLE_MAX_CHUNK_KB) maxChunkKb = Number(env.BUNDLE_MAX_CHUNK_KB) || 0;
  if (env.BUNDLE_MAX_TOTAL_KB) maxTotalKb = Number(env.BUNDLE_MAX_TOTAL_KB) || 0;
  if (env.BUNDLE_BASELINE_TOTAL_KB) baselineTotalKb = env.BUNDLE_BASELINE_TOTAL_KB;
  if (env.BUNDLE_TOLERANCE_KB) toleranceKb = Number(env.BUNDLE_TOLERANCE_KB) || 0;
  if (env.BUNDLE_IGNORE_CHUNKS) ignoreChunks = env.BUNDLE_IGNORE_CHUNKS;
  if (env.BUNDLE_DIST_DIR) distDir = env.BUNDLE_DIST_DIR;
  if (env.BUNDLE_STRICT === 'true') strict = true;

  // 3. CLI flags (highest precedence)
  let noCache = isNoCacheRequested(argv, env);
  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--strict') strict = true;
    else if (arg === '--no-cache') noCache = true;
    else if (arg.startsWith('--max-chunk-kb=')) {
      maxChunkKb = Number(arg.slice('--max-chunk-kb='.length)) || 0;
    } else if (arg.startsWith('--max-total-kb=')) {
      maxTotalKb = Number(arg.slice('--max-total-kb='.length)) || 0;
    } else if (arg.startsWith('--baseline-total-kb=')) {
      baselineTotalKb = arg.slice('--baseline-total-kb='.length);
    } else if (arg.startsWith('--dist-dir=')) {
      distDir = arg.slice('--dist-dir='.length);
    } else if (arg.startsWith('--feature-dir=')) {
      featureDir = arg.slice('--feature-dir='.length);
    } else if (arg.startsWith('--evidence-dir=')) {
      evidenceDir = arg.slice('--evidence-dir='.length);
    }
  }

  try {
    featureDir = resolveActiveFeatureDir(cwd, featureDir, env);
  } catch (err) {
    if (err && err.code === 'AMBIGUOUS_FEATURE_DIR') {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
  if (!evidenceDir && featureDir) {
    const absFeature = path.isAbsolute(featureDir) ? featureDir : path.join(cwd, featureDir);
    if (fs.existsSync(absFeature) && fs.statSync(absFeature).isDirectory()) {
      evidenceDir = `${featureDir}/evidence`;
    }
  }

  const startTimeMs = Date.now();
  let largestChunkKb = 0;
  let largestChunkName = '';
  let totalKb = 0;
  let violations = 0;
  let totalSkipped = false;
  let jsAssetCount = 0;

  const emitGateTelemetry = (status, code) => {
    const durMs = Math.max(0, Date.now() - startTimeMs);
    const args = [
      '--gate=check-bundle-budget',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/bundle-budget.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const projectRoot = resolveProjectRoot(cwd);
  const getCacheParams = () => ({
    maxChunkKb: Number(maxChunkKb) || 0,
    maxTotalKb: Number(maxTotalKb) || 0,
    baselineTotalKb: String(baselineTotalKb || ''),
    toleranceKb: Number(toleranceKb) || 0,
    ignoreChunks: String(ignoreChunks || ''),
    distDir,
    strict: Boolean(strict),
  });

  const writeEvidence = (status) => {
    if (!evidenceDir) return;
    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, 'bundle-budget.json')
      : path.join(cwd, evidenceDir, 'bundle-budget.json');

    const finalFp = computeTreeFingerprint(projectRoot, env);

    const written = writeEvidenceWithHistory(
      outPath,
      {
        gate: 'check-bundle-budget',
        status,
        ...(finalFp ? { tree_fingerprint: finalFp } : {}),
        cached: false,
        metrics: {
          max_chunk_kb: Number(maxChunkKb) || 0,
          largest_chunk_kb: Number(largestChunkKb) || 0,
          ...(largestChunkName ? { largest_chunk_name: largestChunkName } : {}),
          max_total_kb: Number(maxTotalKb) || 0,
          total_bundle_kb: Number(totalKb) || 0,
          violations: Number(violations) || 0,
          grandfathered: Boolean(totalSkipped),
          js_assets: Number(jsAssetCount) || 0,
          empty: (Number(jsAssetCount) || 0) === 0,
        },
        evidence_type: 'production_bundle_budget',
      },
      ['timestamp', 'previous_status']
    );

    if (status === 'passed' && !dryRun && !skipBuild && finalFp) {
      writeGateCache({
        projectRoot,
        gate: 'check-bundle-budget',
        treeFingerprint: finalFp,
        params: getCacheParams(),
        payload: written,
      });
    } else if (status === 'failed') {
      clearGateCache(projectRoot, 'check-bundle-budget');
    }
  };

  log('======================================================================');
  log('[PERFORMANCE GATE] Checking Production Bundle Budget');
  log('======================================================================');

  if (!dryRun && !skipBuild && evidenceDir) {
    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, 'bundle-budget.json')
      : path.join(cwd, evidenceDir, 'bundle-budget.json');
    const currentFp = computeTreeFingerprint(projectRoot, env);
    const cachedPayload = readGateCache({
      projectRoot,
      gate: 'check-bundle-budget',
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
        `⚡ [PERFORMANCE GATE CACHE HIT]: Working tree & budgets unchanged (${currentFp.slice(0, 12)}). Reusing verified pass (pass --no-cache to force re-run).`
      );
      log('✅ [PERFORMANCE GATE PASSED]: Bundle size is strictly within budget.');
      return 0;
    }
  }

  // 1. Execute production build if not skipped
  if (!skipBuild) {
    const pkgPath = path.join(cwd, 'package.json');
    if (fs.existsSync(pkgPath) && !fs.existsSync(path.join(cwd, 'node_modules'))) {
      log('');
      log("❌ [PERFORMANCE GATE FAILED]: 'package.json' exists but 'node_modules/' is missing.");
      log('   Dependencies must be installed before running production build.');
      writeEvidence('failed');
      emitGateTelemetry('failed', 1);
      return 1;
    }

    let pkgRaw = '';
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
      if (commandExists('vp', env)) {
        buildBin = 'vp';
        buildArgs = ['run', 'build'];
        buildDisplay = 'vp run build';
      } else if (fs.existsSync(path.join(cwd, 'node_modules/.bin/vp'))) {
        buildBin = './node_modules/.bin/vp';
        buildArgs = ['run', 'build'];
        buildDisplay = './node_modules/.bin/vp run build';
      } else {
        buildBin = 'npm';
        buildArgs = ['run', 'build'];
        buildDisplay = 'npm run build';
      }
    } else if (commandExists('vp', env)) {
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

    if (buildBin) {
      log(`Executing production build: ${buildDisplay}...`);
      const buildRes = runToolCapture(buildBin, buildArgs, { cwd, env });
      if (buildRes.status !== 0) {
        log(`❌ [PERFORMANCE GATE FAILED]: Production build failed (exit code: ${buildRes.status}).`);
        writeEvidence('failed');
        emitGateTelemetry('failed', buildRes.status);
        return 2;
      }
    } else {
      log(`ℹ️  No build tool or script detected; inspecting existing ${distDir} directory.`);
    }
  }

  const resolveDistExists = (relOrAbs) => {
    const target = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(cwd, relOrAbs);
    return fs.existsSync(target) && fs.statSync(target).isDirectory();
  };

  if (!resolveDistExists(distDir)) {
    for (const candidate of [
      '.next/static',
      '.output/public',
      '.svelte-kit/output/client',
      'build',
      'out',
    ]) {
      if (resolveDistExists(candidate)) {
        log(`ℹ️  Framework output directory detected: ${candidate} (instead of ${distDir})`);
        distDir = candidate;
        break;
      }
    }
  }

  if (!resolveDistExists(distDir)) {
    log(`ℹ️  No distribution directory (${distDir}) found.`);
    log('ℹ️  Skipping bundle budget verification.');
    emitGateTelemetry('skipped', 0);
    return 0;
  }

  // 2. Inspect chunks in dist/
  log(
    `Analyzing asset sizes in ${distDir} (Budget: max chunk ${maxChunkKb}KB, total ${maxTotalKb}KB)...`
  );
  if (ignoreChunks) {
    log(`ℹ️  Grandfathered legacy chunks (glob): ${ignoreChunks}`);
  }

  const ignorePatterns = ignoreChunks
    ? ignoreChunks
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
    : [];
  const isIgnoredChunk = (baseName) =>
    ignorePatterns.some((pattern) => matchesBashGlob(baseName, pattern));

  let totalBytes = 0;
  let largestChunkBytes = 0;
  let ignoredCount = 0;

  for (const asset of collectBundleAssets(distDir, cwd)) {
    const kb = Math.floor(asset.bytes / 1024);
    totalBytes += asset.bytes;
    if (/\.(js|mjs|cjs)$/.test(asset.relPath)) {
      jsAssetCount += 1;
    }

    if (isIgnoredChunk(path.basename(asset.relPath))) {
      ignoredCount += 1;
      log(`ℹ️  Exempted legacy chunk (per-chunk budget skipped): ${asset.relPath} (${kb}KB)`);
      continue;
    }

    if (asset.bytes > largestChunkBytes) {
      largestChunkBytes = asset.bytes;
      largestChunkName = asset.relPath;
    }

    if (kb > maxChunkKb) {
      log(
        `❌ [BUDGET VIOLATION]: Chunk '${asset.relPath}' is ${kb}KB (exceeds budget: ${maxChunkKb}KB).`
      );
      violations += 1;
    }
  }

  totalKb = Math.floor(totalBytes / 1024);
  largestChunkKb = Math.floor(largestChunkBytes / 1024);

  log(
    `Asset summary: Total size = ${totalKb}KB | Largest chunk = ${largestChunkKb}KB (${largestChunkName})`
  );
  if (ignoredCount > 0) {
    log(`ℹ️  Legacy chunks exempted from the per-chunk budget: ${ignoredCount}`);
  }

  if (totalKb > maxTotalKb) {
    if (baselineTotalKb !== '') {
      const baseNum = Number(baselineTotalKb) || 0;
      const allowedTotalKb = baseNum + toleranceKb;
      if (totalKb <= allowedTotalKb) {
        log(
          `⚠️  [BROWNFIELD BUDGET]: total ${totalKb}KB exceeds the ${maxTotalKb}KB budget but stays`
        );
        log(
          `    within the inherited baseline (${baseNum}KB + ${toleranceKb}KB tolerance = ${allowedTotalKb}KB).`
        );
        log('    Treated as pre-existing debt: no regression introduced.');
        totalSkipped = true;
      } else {
        log(
          `❌ [BUDGET VIOLATION]: Total bundle size (${totalKb}KB) grows beyond the inherited baseline`
        );
        log(`   (${baseNum}KB + ${toleranceKb}KB tolerance = ${allowedTotalKb}KB).`);
        violations += 1;
      }
    } else if (strict) {
      log(
        `❌ [BUDGET VIOLATION]: Total bundle size (${totalKb}KB) exceeds total budget (${maxTotalKb}KB).`
      );
      violations += 1;
    } else {
      log(
        `⚠️  [BROWNFIELD BUDGET]: total ${totalKb}KB already exceeds the ${maxTotalKb}KB budget and no`
      );
      log(
        '    baseline is recorded, so this inherited overage does not block the agent.'
      );
      log('    Make it enforceable from now on (no-growth gate):');
      log(`      BUNDLE_BASELINE_TOTAL_KB=${totalKb} bash scripts/check-bundle-budget.sh`);
      log(`      or add "baselineTotalKb": ${totalKb} to .bundle-budget.json`);
      log(
        '    Raise the budget with --max-total-kb=<N> / BUNDLE_MAX_TOTAL_KB=<N>, or force'
      );
      log('    enforcement with --strict / BUNDLE_STRICT=true.');
      totalSkipped = true;
    }
  }

  if (violations > 0) {
    if (dryRun) {
      log('');
      log(
        `⚠️ [PERFORMANCE GATE DRY-RUN]: ${violations} budget violation(s) detected (dry-run mode).`
      );
      writeEvidence('passed');
      emitGateTelemetry('passed', 0);
      return 0;
    }
    log('');
    log(`❌ [PERFORMANCE GATE FAILED]: ${violations} bundle budget violation(s) detected.`);
    log(
      '   Ensure code splitting, dynamic imports, and treeshaking are properly configured,'
    );
    log('   and remove heavyweight or unused dependencies.');
    writeEvidence('failed');
    emitGateTelemetry('failed', 1);
    return 1;
  }

  log('');
  if (jsAssetCount === 0) {
    let entrySource = '';
    for (const candidate of [
      'src/main.tsx',
      'src/main.ts',
      'src/main.jsx',
      'src/main.js',
      'src/App.tsx',
      'src/App.jsx',
      'app/page.tsx',
      'app/page.jsx',
      'pages/index.tsx',
      'pages/index.js',
    ]) {
      if (fs.existsSync(path.join(cwd, candidate))) {
        entrySource = candidate;
        break;
      }
    }

    if (entrySource) {
      log(`❌ [PERFORMANCE GATE FAILED]: ${distDir} contains no JavaScript asset.`);
      log(`   '${entrySource}' is an application entry, so the build emitted no app.`);
      log(
        '   Inspect the build output above: a successful build that drops the entry'
      );
      log('   is a broken build, not a small one.');
      writeEvidence('failed');
      emitGateTelemetry('failed', 1);
      return 2;
    }

    log(`⚠️  [PERFORMANCE GATE PASSED WITH WARNINGS]: ${distDir} has no JavaScript asset.`);
    log('   There is no application bundle to grade, so this pass measures nothing.');
    log('   Evidence records js_assets: 0 / empty: true for that reason.');
    writeEvidence('passed');
    emitGateTelemetry('passed', 0);
    return 0;
  }

  if (totalSkipped) {
    log(
      '⚠️ [PERFORMANCE GATE PASSED WITH WARNINGS]: chunk budgets respected; total budget grandfathered.'
    );
  } else {
    log('✅ [PERFORMANCE GATE PASSED]: Bundle size is strictly within budget.');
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
  process.exit(runCheckBundleBudget(process.argv.slice(2)));
}
