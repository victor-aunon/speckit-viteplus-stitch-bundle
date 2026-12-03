#!/usr/bin/env node
// ==============================================================================
// check-design-artifacts.mjs — Deterministic Design-Artifact Gate
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  resolveActiveFeatureDir,
  writeEvidenceWithHistory,
  commandExists,
  emitTelemetry,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

const HELP_TEXT = `Usage: check-design-artifacts.sh [options]

Fails when the design artifacts required by the UI gates are missing or invalid.

Options:
  --help                 Show this help message
  --feature-dir=<path>   Feature directory (default: newest under specs/)
  --designs-dir=<path>   Designs directory (default: <feature-dir>/designs)
  --allow-missing        Do not fail when there is no designs directory (evidence: skipped)
  --evidence-dir=<path>  Directory to write machine evidence JSON
  --dry-run              Report problems without failing

Exit Codes:
  0                      Artifacts are present and valid (or skipped)
  1                      Missing or invalid design artifacts
  2                      Invalid configuration
`;

export function runCheckDesignArtifacts(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let featureDir = '';
  let designsDir = '';
  let allowMissing = false;
  let evidenceDir = '';
  let dryRun = false;

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--designs-dir=')) designsDir = arg.slice('--designs-dir='.length);
    else if (arg === '--allow-missing') allowMissing = true;
    else if (arg.startsWith('--evidence-dir=')) evidenceDir = arg.slice('--evidence-dir='.length);
    else if (arg === '--dry-run') dryRun = true;
  }

  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));

  if (!featureDir && env.SPECIFY_FEATURE_DIR) {
    featureDir = env.SPECIFY_FEATURE_DIR;
  }
  if (!featureDir && !designsDir) {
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
  if (!designsDir && featureDir) {
    designsDir = `${featureDir}/designs`;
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
      '--gate=check-design-artifacts',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (details) args.push(`--details=${details}`);
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/design-artifacts.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const writeEvidence = (status, missing, tokensCount, screensCount) => {
    if (!evidenceDir) return;
    let designsSeal = '';
    const sealScript = path.join(scriptDir, 'design-seal.sh');
    if (designsDir && fs.existsSync(sealScript)) {
      const bashBin =
        process.platform === 'win32' ? commandExists('bash', env) || 'bash' : 'bash';
      const sealRes = spawnSync(bashBin, [sealScript, `--designs-dir=${designsDir}`], {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (sealRes.status === 0) {
        designsSeal = String(sealRes.stdout || '').trim();
      }
    }

    const outPath = resolveCwd(path.join(evidenceDir, 'design-artifacts.json'));
    writeEvidenceWithHistory(
      outPath,
      {
        gate: 'check-design-artifacts',
        status,
        ...(status === 'skipped' ? { reason: 'no_designs_declared' } : {}),
        ...(designsDir ? { designs_dir: designsDir } : {}),
        ...(designsSeal ? { designs_seal: designsSeal } : {}),
        ...(featureDir ? { feature_dir: featureDir } : {}),
        tokens_count: Number(tokensCount) || 0,
        screens_count: Number(screensCount) || 0,
        missing,
        evidence_type: 'design_artifacts',
      },
      ['timestamp', 'previous_status']
    );
  };

  log('======================================================================');
  log('[DESIGN GATE] Verifying design artifacts');
  log('======================================================================');

  const absDesignsDir = designsDir ? resolveCwd(designsDir) : '';
  if (
    !absDesignsDir ||
    !fs.existsSync(absDesignsDir) ||
    !fs.statSync(absDesignsDir).isDirectory()
  ) {
    if (allowMissing) {
      log(
        `ℹ️  No designs directory found (${designsDir || 'none'}); allowed by --allow-missing (evidence: skipped).`
      );
      writeEvidence('skipped', [], 0, 0);
      emitGateTelemetry('skipped', 0, '{"reason":"allowed_missing"}');
      return 0;
    }
    log(`❌ [DESIGN GATE FAILED]: designs directory not found: '${designsDir || 'none'}'.`);
    log('   A UI feature must generate screens, tokens.css and routes-manifest.json.');
    log('   Local wireframe HTML is a valid fallback when Stitch is disabled.');
    writeEvidence('failed', ['designs_dir'], 0, 0);
    emitGateTelemetry('failed', 1, '{"missing":["designs_dir"]}');
    return 1;
  }

  const missing = [];
  const tokensFile = path.join(absDesignsDir, 'tokens.css');
  let tokensCount = 0;

  if (!fs.existsSync(tokensFile) || !fs.statSync(tokensFile).isFile()) {
    missing.push('tokens.css');
  } else {
    const content = fs.readFileSync(tokensFile, 'utf8');
    const matches = content.match(/--[A-Za-z0-9_-]+\s*:/g);
    tokensCount = matches ? matches.length : 0;
    if (tokensCount === 0) {
      log('❌ [DESIGN GATE]: tokens.css declares no CSS custom properties.');
      missing.push('tokens.css:no_tokens');
    }
  }

  const screensCount = fs
    .readdirSync(absDesignsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html')).length;
  if (screensCount === 0) {
    missing.push('screens_html');
  }

  const manifestFile = path.join(absDesignsDir, 'routes-manifest.json');
  if (!fs.existsSync(manifestFile) || !fs.statSync(manifestFile).isFile()) {
    missing.push('routes-manifest.json');
  } else {
    let manifestOutput = '';
    let manifestStatus = 0;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      if (!manifest || !Array.isArray(manifest.screens) || manifest.screens.length === 0) {
        manifestOutput = 'screens must be a non-empty array';
        manifestStatus = 1;
      } else {
        const problems = [];
        manifest.screens.forEach((screen, index) => {
          const label = screen && screen.id ? screen.id : `screen[${index}]`;
          if (!screen || typeof screen.id !== 'string' || screen.id.trim() === '') {
            problems.push(`${label}: missing "id"`);
          }
          if (!screen || typeof screen.route !== 'string' || !screen.route.startsWith('/')) {
            problems.push(`${label}: "route" must start with "/"`);
          }
          if (!screen || typeof screen.selector !== 'string' || screen.selector.trim() === '') {
            problems.push(`${label}: missing "selector"`);
          }
          if (screen && screen.fixtures && typeof screen.fixtures === 'object') {
            for (const [endpoint, fixturePath] of Object.entries(screen.fixtures)) {
              const candidate = path.resolve(absDesignsDir, String(fixturePath));
              if (!fs.existsSync(candidate)) {
                problems.push(`${label}: fixture for "${endpoint}" not found: ${fixturePath}`);
              }
            }
          }
        });
        if (problems.length > 0) {
          manifestOutput = problems.join('; ');
          manifestStatus = 1;
        }
      }
    } catch (err) {
      manifestOutput = `invalid JSON: ${err.message}`;
      manifestStatus = 1;
    }

    if (manifestStatus !== 0) {
      log(`❌ [DESIGN GATE]: routes-manifest.json is invalid: ${manifestOutput}`);
      missing.push('routes-manifest.json:invalid');
    }
  }

  if (missing.length > 0) {
    log('');
    log(`❌ [DESIGN GATE FAILED]: ${missing.length} design artifact problem(s):`);
    for (const item of missing) {
      log(`   - ${item}`);
    }
    log(
      '   Generate them (wireframe HTML is acceptable when Stitch is disabled) before implementing.'
    );
    if (dryRun) {
      log('ℹ️  --dry-run: reporting only.');
      writeEvidence('failed', missing, tokensCount, screensCount);
      emitGateTelemetry('failed', 0, '{"dry_run":true}');
      return 0;
    }
    writeEvidence('failed', missing, tokensCount, screensCount);
    emitGateTelemetry('failed', 1);
    return 1;
  }

  log(`✓ tokens.css declares ${tokensCount} design token(s)`);
  log(`✓ ${screensCount} screen HTML file(s) present`);
  log('✓ routes-manifest.json is valid and its fixtures exist');
  log('');
  log('✅ [DESIGN GATE PASSED]: design artifacts are complete.');
  writeEvidence('passed', [], tokensCount, screensCount);
  emitGateTelemetry(
    'passed',
    0,
    JSON.stringify({ tokens_count: tokensCount, screens_count: screensCount })
  );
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
  process.exit(runCheckDesignArtifacts(process.argv.slice(2)));
}
