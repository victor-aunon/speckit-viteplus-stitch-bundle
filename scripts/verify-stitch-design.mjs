#!/usr/bin/env node
/**
 * verify-stitch-design.mjs — Playwright Stitch Visual & Token Quality Gate.
 *
 * Verifies:
 *   1. Pre-flight port availability (never grades an already-running dev server).
 *   2. Design seal integrity (`design-seal.sh`) against `design-artifacts.json`.
 *   3. `tokens.css` custom property declarations (`--tokens-only` writes dedicated artifact).
 *   4. Route & component contract integrity (`check-contracts.sh` / `runCheckContracts`).
 *   5. Golden reference rendering (`render-design-goldens.mjs`) & Playwright execution
 *      (with `NO_PROXY=localhost,127.0.0.1` and `--calibrate` ratio reporting).
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
import { runCheckContracts } from './check-contracts.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: verify-stitch-design.sh [options]

Playwright visual verification gate against Google Stitch screenshots.

Options:
  --help                    Show this help message
  --feature-dir=<path>      Path to the feature directory (e.g. specs/001-feature)
  --tokens-only             Validate tokens.css structure without launching Playwright.
                            Structural only: writes stitch-design-tokens.json, never
                            stitch-design.json, and is rejected with --require-ui.
  --calibrate               Render the reference screens, compare the app against
                            them, and PRINT the per-screen diff ratio without failing.
                            Use it to choose a tolerance with data instead of guessing;
                            exits 0 unless the run cannot execute at all.
  --update-snapshots        Regenerate the golden screenshots from designs/<id>.html.
                            The HTML is the design master: this NEVER promotes the app's
                            current render to the baseline (that would silently bless a
                            regression), so the flag is now the same work the gate always
                            does, stated explicitly.
  --skip-orphans            Skip orphan UI component detection during contract check
  --require-ui              Fail if UI/Stitch designs are missing (do not skip)
  --evidence-dir=<path>     Directory to write machine evidence JSON (default: <feature-dir>/evidence)
  --scope=<path>            Feature slice scope
  --no-cache                Bypass tree-fingerprint gate cache and force full Playwright run

Exit Codes:
  0                         All visual tests passed or UI verification does not apply
  1                         Visual differences detected above tolerance threshold, or UI artifacts missing when required
  2                         Failure running Playwright or configuration error
`;

function resolveVisualPort(cwd, env) {
  if (env.PLAYWRIGHT_TEST_BASE_URL) {
    const match = /^[a-z]+:\/\/[^:/]+:(\d+)/.exec(env.PLAYWRIGHT_TEST_BASE_URL);
    if (match) return match[1];
  }
  if (env.PLAYWRIGHT_PORT) return env.PLAYWRIGHT_PORT;
  if (env.PORT) return env.PORT;

  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.next || deps.nuxt) return '3000';
      if (deps.astro) return '4321';
    } catch {
      // default 5173
    }
  }
  return '5173';
}

function findFirstDesignSpec(cwd, featureDir) {
  const roots = [
    path.join(cwd, 'tests/design'),
    path.isAbsolute(featureDir) ? featureDir : path.join(cwd, featureDir),
  ];

  const walk = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) return '';
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return '';
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.spec.ts')) {
        return full;
      }
      if (entry.isDirectory()) {
        const sub = walk(full, depth + 1);
        if (sub) return sub;
      }
    }
    return '';
  };

  for (const r of roots) {
    const hit = walk(r, 1);
    if (hit) return hit;
  }
  return '';
}

function formatCalibrationTable(rawOutput) {
  const start = rawOutput.indexOf('{');
  if (start === -1) return ['  (could not parse the Playwright JSON report)'];
  let report;
  try {
    report = JSON.parse(rawOutput.slice(start));
  } catch {
    return ['  (could not parse the Playwright JSON report)'];
  }

  const rows = [];
  const failures = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.errors)) {
      for (const error of node.errors) {
        const message = String(error && error.message ? error.message : '').replace(
          /\u001b\[[0-9;]*m/g,
          ''
        );
        failures.push(message);
        const snapshot = /Snapshot:\s*(.+)/.exec(message);
        const diff = /(\d+) pixels \(ratio ([0-9.]+)/.exec(message);
        if (snapshot && diff) {
          rows.push({
            screen: snapshot[1].trim(),
            pixels: Number(diff[1]),
            ratio: Number(diff[2]),
          });
        }
      }
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(report);

  const stats = report.stats || {};
  const failedTests = Number(stats.unexpected) || 0;
  const ranTests = Number(stats.expected) || 0;

  if (rows.length === 0) {
    if (failedTests > 0) {
      const out = [
        `  ${failedTests} visual test(s) failed WITHOUT producing a pixel diff.`,
        '  That is not a match: the comparison never ran. First error:',
      ];
      const first = (failures[0] || '')
        .split('\n')
        .filter(Boolean)
        .slice(0, 4);
      for (const line of first) out.push(`    ${line.trim()}`);
      return out;
    }
    if (ranTests === 0) {
      return ['  No visual tests executed.'];
    }
    return ['  Every screen is pixel-identical to its reference.'];
  }

  rows.sort((a, b) => b.ratio - a.ratio);
  const out = [
    '  SCREEN                                   RATIO    PIXELS',
    `  ${'-'.repeat(58)}`,
  ];
  for (const row of rows) {
    out.push(`  ${row.screen.padEnd(40)}${String(row.ratio).padEnd(9)}${row.pixels}`);
  }
  out.push('');
  out.push('  Screens not listed above matched their reference exactly.');
  return out;
}

export function runVerifyStitchDesign(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let featureDir = '';
  let updateSnapshots = false;
  let calibrate = false;
  let tokensOnly = false;
  let skipOrphans = false;
  let requireUi = false;
  let noCache = isNoCacheRequested(argv, env);
  let evidenceDir = '';
  let scopeDir = '';

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg === '--tokens-only') tokensOnly = true;
    else if (arg === '--update-snapshots') updateSnapshots = true;
    else if (arg === '--calibrate') calibrate = true;
    else if (arg === '--skip-orphans') skipOrphans = true;
    else if (arg === '--require-ui') requireUi = true;
    else if (arg === '--no-cache') noCache = true;
    else if (arg.startsWith('--evidence-dir=')) {
      evidenceDir = arg.slice('--evidence-dir='.length);
    } else if (arg.startsWith('--scope=')) scopeDir = arg.slice('--scope='.length);
  }

  if (!requireUi && (env.SPECIFY_HAS_UI === 'true' || env.SPECIFY_HAS_UI === '1')) {
    requireUi = true;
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
  let EV_WARNINGS = [];

  const emitGateTelemetry = (status, code) => {
    const durMs = Math.max(0, Date.now() - startTimeMs);
    const args = [
      '--gate=verify-stitch-design',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (scopeDir) args.push(`--scope=${scopeDir}`);
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/stitch-design.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const projectRoot = resolveProjectRoot(cwd);
  const getCacheParams = () => ({
    featureDir,
    scopeDir,
    skipOrphans,
    requireUi,
    tolerance: String(env.SPECIFY_DESIGN_TOLERANCE ?? '0.05'),
  });

  const writeEvidence = (status, tokensCount) => {
    if (!evidenceDir) return;
    const fileName = tokensOnly ? 'stitch-design-tokens.json' : 'stitch-design.json';
    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, fileName)
      : path.join(cwd, evidenceDir, fileName);

    const finalFp = computeTreeFingerprint(projectRoot, env);

    const written = writeEvidenceWithHistory(
      outPath,
      {
        gate: 'verify-stitch-design',
        status,
        ...(status === 'skipped' ? { reason: 'no_ui_declared' } : {}),
        tokens_count: Number(tokensCount) || 0,
        ...(featureDir ? { feature_dir: featureDir } : {}),
        ...(finalFp ? { tree_fingerprint: finalFp } : {}),
        cached: false,
        tokens_only: tokensOnly,
        full_visual_verification: !tokensOnly && status === 'passed',
        warnings: EV_WARNINGS,
        evidence_type: tokensOnly ? 'visual_design_tokens_structure' : 'visual_design',
      },
      ['timestamp', 'previous_status']
    );

    if (!tokensOnly && !calibrate) {
      if (status === 'passed' && !updateSnapshots && finalFp) {
        writeGateCache({
          projectRoot,
          gate: 'verify-stitch-design',
          treeFingerprint: finalFp,
          params: getCacheParams(),
          payload: written,
        });
      } else if (status === 'failed') {
        clearGateCache(projectRoot, 'verify-stitch-design');
      }
    }
  };

  if (!tokensOnly && !calibrate && !updateSnapshots && evidenceDir) {
    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, 'stitch-design.json')
      : path.join(cwd, evidenceDir, 'stitch-design.json');
    const currentFp = computeTreeFingerprint(projectRoot, env);
    const cachedPayload = readGateCache({
      projectRoot,
      gate: 'verify-stitch-design',
      treeFingerprint: currentFp,
      params: getCacheParams(),
      evidencePath: outPath,
      noCache,
      env,
    });
    if (cachedPayload && cachedPayload.full_visual_verification === true) {
      writeEvidenceWithHistory(
        outPath,
        { ...cachedPayload, tree_fingerprint: currentFp, cached: true },
        ['timestamp', 'previous_status']
      );
      emitGateTelemetry('passed', 0);
      log('======================================================================');
      log('[VISUAL GATE] Starting Playwright Stitch visual validation');
      log('======================================================================');
      log(
        `⚡ [VISUAL GATE CACHE HIT]: Working tree & designs unchanged (${currentFp.slice(0, 12)}). Reusing verified pass (pass --no-cache to force re-run).`
      );
      log('');
      log('✅ [VISUAL GATE PASSED]: Implementation matches Stitch design faithfully.');
      return 0;
    }
  }

  // Pre-flight port check when launching Playwright
  if (!tokensOnly) {
    const visualPort = resolveVisualPort(cwd, env);
    if (commandExists('lsof', env)) {
      const lsofRes = spawnSync('lsof', ['-nP', `-iTCP:${visualPort}`, '-sTCP:LISTEN'], {
        env,
        stdio: 'ignore',
      });
      if (lsofRes.status === 0) {
        log('');
        log(`❌ [VISUAL GATE ERROR]: port ${visualPort} is already in use by another process.`);
        log(
          '   This gate never grades a server it did not start: a leftover dev server or a'
        );
        log(
          '   foreign app on that port would be compared against the design master, and the'
        );
        log('   verdict would be about the wrong application.');
        log('   Release it and re-run:');
        log(`     lsof -ti tcp:${visualPort} | xargs kill`);
        log('   Or point the gate at a free port:');
        log('     PLAYWRIGHT_PORT=<free port> bash .specify/scripts/bash/verify-stitch-design.sh');
        emitGateTelemetry('failed', 2);
        return 2;
      }
    }
  }

  log('======================================================================');
  log('[VISUAL GATE] Starting Playwright Stitch visual validation');
  log('======================================================================');

  if (tokensOnly && requireUi) {
    log('❌ [VISUAL GATE FAILED]: --tokens-only is incompatible with --require-ui.');
    log(
      '   Structural token validation cannot prove that a UI renders or matches the design.'
    );
    log('   Run the full Playwright gate, or drop --require-ui if this feature has no UI.');
    return 2;
  }

  const absFeatureDir = featureDir
    ? path.isAbsolute(featureDir)
      ? featureDir
      : path.join(cwd, featureDir)
    : '';
  const absDesignsDir = absFeatureDir ? path.join(absFeatureDir, 'designs') : '';

  if (!absDesignsDir || !fs.existsSync(absDesignsDir) || !fs.statSync(absDesignsDir).isDirectory()) {
    if (requireUi) {
      log(
        '❌ [VISUAL GATE FAILED]: UI verification is required (--require-ui or SPECIFY_HAS_UI=true),'
      );
      log(`   but designs directory does not exist: '${featureDir || 'none'}/designs'.`);
      log(
        '   Every feature with UI must generate Stitch screens, tokens.css, and routes-manifest.json.'
      );
      emitGateTelemetry('failed', 1);
      writeEvidence('failed', 0);
      return 1;
    }
    log(`ℹ️  [VISUAL GATE]: No designs directory found in feature (${featureDir || 'none'}).`);
    log('ℹ️  Skipping visual verification (no UI / Stitch designs declared).');
    writeEvidence('skipped', 0);
    emitGateTelemetry('skipped', 0);
    return 0;
  }

  log(`✓ Design directory found: ${featureDir}/designs`);

  // Verify design seal against design-artifacts.json
  const sealScript = path.join(scriptDir, 'design-seal.sh');
  const sealEvidenceRel = `${evidenceDir || `${featureDir}/evidence`}/design-artifacts.json`;
  const sealEvidenceAbs = path.isAbsolute(sealEvidenceRel)
    ? sealEvidenceRel
    : path.join(cwd, sealEvidenceRel);

  if (fs.existsSync(sealScript) && fs.existsSync(sealEvidenceAbs)) {
    let sealed = '';
    try {
      const artJson = JSON.parse(fs.readFileSync(sealEvidenceAbs, 'utf8'));
      if (artJson && typeof artJson.designs_seal === 'string') {
        sealed = artJson.designs_seal;
      }
    } catch {
      sealed = '';
    }
    if (sealed) {
      const bashBin =
        process.platform === 'win32' ? commandExists('bash', env) || 'bash' : 'bash';
      const sealRes = spawnSync(
        bashBin,
        [sealScript, `--designs-dir=${featureDir}/designs`],
        { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const currentSeal = String(sealRes.stdout || '').trim();
      if (currentSeal !== sealed) {
        log('');
        log(
          '❌ [VISUAL GATE FAILED]: the design master changed after the design gate approved it.'
        );
        log(`   sealed:  ${sealed}`);
        log(`   current: ${currentSeal}`);
        log(
          `   ${featureDir}/designs/ is the reference this gate grades against. Editing it`
        );
        log(
          '   during implementation or repair makes the comparison meaningless: the audit'
        );
        log('   would be grading the implementation against itself.');
        log('   If the design really has to change, do it deliberately:');
        log(
          '     bash .specify/scripts/bash/check-design-artifacts.sh   # re-seals, and logs it'
        );
        log('   then commit the new master together with the implementation it describes.');
        writeEvidence('failed', 0);
        return 1;
      }
      log(`✓ Design master unchanged since the design gate (sealed ${sealed.slice(0, 12)})`);
    }
  }

  // Validate tokens.css
  const tokensFile = path.join(absDesignsDir, 'tokens.css');
  const hasPng = fs
    .readdirSync(absDesignsDir, { withFileTypes: true })
    .some((e) => e.isFile() && e.name.endsWith('.png'));
  const hasUiArtifacts =
    fs.existsSync(path.join(absDesignsDir, 'routes-manifest.json')) || hasPng;

  if (!fs.existsSync(tokensFile)) {
    if (hasUiArtifacts || requireUi) {
      log(
        '❌ [VISUAL GATE FAILED]: Stitch UI artifacts exist (or UI is required) but tokens.css is missing.'
      );
      log(
        '   tokens.css is the canonical design-token source of truth generated by Stitch.'
      );
      emitGateTelemetry('failed', 1);
      writeEvidence('failed', 0);
      return 1;
    }
    log('ℹ️  [VISUAL GATE]: No tokens.css found and no UI artifacts declared.');
    log('ℹ️  Skipping visual verification (no UI / Stitch designs declared).');
    writeEvidence('skipped', 0);
    emitGateTelemetry('skipped', 0);
    return 0;
  }

  const tokensRaw = fs.readFileSync(tokensFile, 'utf8');
  const tokenMatches = tokensRaw.match(/--[A-Za-z0-9_-]+\s*:/g);
  const tokenCount = tokenMatches ? tokenMatches.length : 0;

  if (tokenCount === 0) {
    log('❌ [VISUAL GATE FAILED]: tokens.css does not declare any CSS custom properties.');
    log('   Stitch must provide at least one --design-token: value declaration.');
    emitGateTelemetry('failed', 1);
    writeEvidence('failed', 0);
    return 1;
  }

  log(`✓ tokens.css declares ${tokenCount} design token(s)`);

  if (tokensOnly) {
    log('');
    log('✅ [TOKENS GATE PASSED]: Stitch tokens.css structure is valid.');
    log('   Structural check only. No rendering, no snapshots, no visual fidelity claim.');
    writeEvidence('passed', tokenCount);
    emitGateTelemetry('passed', 0);
    return 0;
  }

  // Validate route and component contracts via check-contracts.sh (in-process)
  const contractScript = path.join(scriptDir, 'check-contracts.sh');
  if (fs.existsSync(contractScript)) {
    const contractFlags = [`--feature-dir=${featureDir}`, '--check-atomic'];
    if (!skipOrphans) contractFlags.push('--check-orphans');
    if (scopeDir) contractFlags.push(`--scope=${scopeDir}`);
    if (requireUi) contractFlags.push('--require-ui');

    const contractStatus = runCheckContracts(contractFlags, { cwd, env, scriptDir, log });
    if (contractStatus !== 0) {
      log('');
      log('❌ [VISUAL GATE FAILED]: Route or component contract violations detected.');
      return 1;
    }
  }

  if (!commandExists('npx', env)) {
    log("⚠️ [VISUAL GATE ERROR]: 'npx' is not available to run Playwright.");
    return 2;
  }

  // Render golden references from designs/*.html
  const goldensScript = path.join(scriptDir, 'render-design-goldens.mjs');
  if (fs.existsSync(goldensScript)) {
    log('Rendering golden references from designs/*.html...');
    const goldensJsonOut = `${evidenceDir || `${featureDir}/evidence`}/design-goldens.json`;
    const goldensRes = runToolCapture(
      process.execPath,
      [goldensScript, `--feature-dir=${featureDir}`, `--json=${goldensJsonOut}`],
      { cwd, env: { ...env, FEATURE_DIR: featureDir } }
    );
    if (goldensRes.status !== 0) {
      log('');
      log('❌ [VISUAL GATE ERROR]: could not render the reference screenshots.');
      log('   Without a reference there is nothing to compare against, and reporting');
      log("   'no differences' would be a false green.");
      emitGateTelemetry('failed', goldensRes.status);
      writeEvidence('failed', tokenCount);
      return 2;
    }
  } else {
    log('⚠️  [VISUAL GATE ERROR]: render-design-goldens.mjs is not installed or node is missing.');
    log('   The app cannot be compared against the design master without it.');
    emitGateTelemetry('failed', 2);
    writeEvidence('failed', tokenCount);
    return 2;
  }

  let configFile = '';
  for (const candidate of [
    'playwright.design.config.ts',
    '.specify/templates/playwright.design.config.ts',
    '.specify/templates/playwright.design.config.ts.tmpl',
  ]) {
    if (fs.existsSync(path.join(cwd, candidate))) {
      configFile = candidate;
      break;
    }
  }

  if (!configFile) {
    log('❌ [VISUAL GATE ERROR]: no Playwright design config found.');
    log("   Expected 'playwright.design.config.ts' in the project root, or the bundle");
    log("   template at '.specify/templates/playwright.design.config.ts'.");
    emitGateTelemetry('failed', 2);
    writeEvidence('failed', tokenCount);
    return 2;
  }

  const designSpec = findFirstDesignSpec(cwd, featureDir);
  if (!designSpec) {
    log('❌ [VISUAL GATE ERROR]: no Playwright design spec found.');
    log(
      "   Copy '.specify/templates/design-audit.spec.ts' to 'tests/design/design-audit.spec.ts'"
    );
    log('   (the bundle ships it under .specify/templates) before claiming visual verification.');
    emitGateTelemetry('failed', 2);
    writeEvidence('failed', tokenCount);
    return 2;
  }

  if (updateSnapshots) {
    log(
      'ℹ️  --update-snapshots: goldens were regenerated from designs/*.html (the design master).'
    );
    log("   The app's current render is never promoted to the baseline.");
  }

  const noProxyVal = `localhost,127.0.0.1${env.NO_PROXY ? `,${env.NO_PROXY}` : ''}`;
  const pwEnv = {
    ...env,
    FEATURE_DIR: featureDir,
    NO_PROXY: noProxyVal,
    no_proxy: noProxyVal,
    ...(calibrate ? { SPECIFY_DESIGN_TOLERANCE: '0' } : {}),
  };

  if (calibrate) {
    log('');
    log('[CALIBRATION] Comparing the implementation against the design master (report only).');
    const calRes = spawnSync(
      'npx',
      ['playwright', 'test', `--config=${configFile}`, '--reporter=json'],
      {
        cwd,
        env: pwEnv,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        shell: process.platform === 'win32',
      }
    );
    const combinedRaw = `${calRes.stdout || ''}${calRes.stderr || ''}`;
    for (const line of formatCalibrationTable(combinedRaw)) {
      log(line);
    }
    log('');
    log('✅ [CALIBRATION COMPLETE]: report only, no gate verdict written.');
    log('   Pick a tolerance from the ratios above (the config default is 0.05) and set');
    log('   SPECIFY_DESIGN_TOLERANCE, or edit maxDiffPixelRatio in the design config.');
    emitGateTelemetry('calibration', 0);
    return 0;
  }

  log(`Executing visual fidelity tests with config '${configFile}'...`);
  const pwRes = runToolCapture(
    'npx',
    ['playwright', 'test', `--config=${configFile}`],
    { cwd, env: pwEnv }
  );

  EV_WARNINGS = pwRes.output
    .split(/\r?\n/)
    .filter((line) => line.includes('[DESIGN-AUDIT] warning:'))
    .map((line) => line.replace(/^.*\[DESIGN-AUDIT\] warning:\s*/, '').trim())
    .filter(Boolean);

  if (EV_WARNINGS.length > 0) {
    log('');
    log('⚠️  [VISUAL GATE WARNINGS]: mismatch tolerated on screen(s) without a seed:');
    for (const warning of EV_WARNINGS) {
      log(`   - ${warning}`);
    }
  }

  if (pwRes.status !== 0) {
    log('');
    log('❌ [VISUAL GATE FAILED]: Render does not match Stitch design.');
    log('Review the difference report generated by Playwright.');
    emitGateTelemetry('failed', 1);
    writeEvidence('failed', tokenCount);
    return 1;
  }

  log('');
  log('✅ [VISUAL GATE PASSED]: Implementation matches Stitch design faithfully.');
  writeEvidence('passed', tokenCount);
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
  process.exit(runVerifyStitchDesign(process.argv.slice(2)));
}
