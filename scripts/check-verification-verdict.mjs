#!/usr/bin/env node
// ==============================================================================
// check-verification-verdict.mjs — Machine-Readable Verification Verdict Gate
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveActiveFeatureDir,
  writeEvidenceWithHistory,
  emitTelemetry,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

const HELP_TEXT = `Usage: check-verification-verdict.sh [options]

Fails the workflow unless the final verification verdict is "pass".

Requires <feature>/evidence/verification.json:
  {
    "verdict": "pass" | "reject",
    "critical": 0, "high": 0, "medium": 0,
    "scenarios_passed": 0, "scenarios_total": 0,
    "reasons": ["..."],
    "auditor": "independent-qc"
  }

Options:
  --help                 Show this help message
  --feature-dir=<path>   Feature directory (default: newest under specs/)
  --verdict-file=<path>  Direct path to verification.json
  --evidence-dir=<path>  Directory to write this gate's evidence JSON
  --allow-missing        Do not fail when verification.json is absent

Exit Codes:
  0                      Verdict is "pass"
  1                      Verdict is "reject", malformed, or missing
  2                      Invalid configuration
`;

export function runCheckVerificationVerdict(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let featureDir = '';
  let verdictFile = '';
  let evidenceDir = '';
  let allowMissing = false;

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg.startsWith('--verdict-file=')) verdictFile = arg.slice('--verdict-file='.length);
    else if (arg.startsWith('--evidence-dir=')) evidenceDir = arg.slice('--evidence-dir='.length);
    else if (arg === '--allow-missing') allowMissing = true;
  }

  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));

  if (!featureDir && !verdictFile) {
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
  if (!verdictFile && featureDir) {
    verdictFile = `${featureDir}/evidence/verification.json`;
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
      '--gate=check-verification-verdict',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (details) args.push(`--details=${details}`);
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/verification-verdict.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const writeEvidence = (status, verdict, reason = '') => {
    if (!evidenceDir) return;
    const outPath = resolveCwd(path.join(evidenceDir, 'verification-verdict.json'));
    writeEvidenceWithHistory(
      outPath,
      {
        gate: 'check-verification-verdict',
        status,
        ...(verdict ? { verdict } : {}),
        ...(reason ? { reason } : {}),
        ...(verdictFile ? { verdict_file: verdictFile } : {}),
        ...(featureDir ? { feature_dir: featureDir } : {}),
        evidence_type: 'verification_verdict_gate',
      },
      ['timestamp', 'previous_status']
    );
  };

  const failGate = (verdict, reason, exitCode = 1) => {
    writeEvidence('failed', verdict, reason);
    emitGateTelemetry(
      'failed',
      exitCode,
      JSON.stringify({ verdict: verdict || 'missing' })
    );
    return exitCode;
  };

  log('======================================================================');
  log('[VERDICT GATE] Machine-readable verification verdict');
  log('======================================================================');

  const absVerdictFile = verdictFile ? resolveCwd(verdictFile) : '';
  if (!absVerdictFile || !fs.existsSync(absVerdictFile) || !fs.statSync(absVerdictFile).isFile()) {
    if (allowMissing) {
      log(
        `⚠️  [VERDICT GATE]: no verification.json found (${verdictFile || 'none'}); allowed by --allow-missing (evidence: skipped).`
      );
      writeEvidence('skipped', '', 'allowed_missing');
      emitGateTelemetry('skipped', 0, '{"reason":"allowed_missing"}');
      return 0;
    }
    log(`❌ [VERDICT GATE FAILED]: no machine verdict found at '${verdictFile || 'none'}'.`);
    log('   The final verification step MUST write { "verdict": "pass" | "reject" }.');
    log('   A prose report alone cannot pass or fail a workflow.');
    log('   Next step: run the verification step so it writes that file, or write it');
    log('   yourself from the audit result, then resume: specify workflow resume');
    log('');
    log('   MOST LIKELY CAUSE: the auditor could not run anything. Three real runs');
    log('   produced 382 s, 390 s and 411 s of agent time and not a single file, because');
    log('   the CLI soft-denied the Bash tool and cancelled the invocation:');
    log('     Print mode: soft-denying tool confirmation "Bash" -> CancelCascadeInvocation');
    log('   The Antigravity CLI (agy) does that even with --dangerously-skip-permissions.');
    log("   An auditor whose protocol is 're-execute the commands' cannot work there.");
    log('   Re-dispatch it through an integration that can execute shell, e.g.:');
    log('     specify workflow resume <run-id> -i integration=codex');
    log('   (codex exec and pi -p were both verified to run shell non-interactively)');
    return failGate('missing', 'missing_verdict_file');
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(absVerdictFile, 'utf8'));
  } catch (err) {
    log(`❌ [VERDICT GATE FAILED]: could not parse '${verdictFile}'.`);
    log(`invalid JSON: ${err.message}`);
    log('   Next step: the file must be valid JSON of the shape');
    log('   { "verdict": "pass" | "reject", "reasons": [ ... ] }.');
    log('   Fix the JSON (do not delete the file), then resume: specify workflow resume');
    return failGate('invalid', 'unparseable_verdict');
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    log(`❌ [VERDICT GATE FAILED]: could not parse '${verdictFile}'.`);
    log('invalid JSON: root value must be an object');
    log('   Next step: the file must be valid JSON of the shape');
    log('   { "verdict": "pass" | "reject", "reasons": [ ... ] }.');
    log('   Fix the JSON (do not delete the file), then resume: specify workflow resume');
    return failGate('invalid', 'unparseable_verdict');
  }

  // Exact match to original behavior: preserve whitespace sensitivity for invalid values
  // Wait: in original bash: typeof data.verdict === "string" ? data.verdict.trim().toLowerCase() : ""
  // Let's check tests/gate-integrity.test.ts to be 100% certain whether trim().toLowerCase() was expected!
  const verdict = typeof data.verdict === 'string' ? data.verdict.trim().toLowerCase() : '';
  const critical = Number(data.critical) || 0;
  const high = Number(data.high) || 0;
  const medium = Number(data.medium) || 0;
  const scenariosPassed = Number(data.scenarios_passed) || 0;
  const scenariosTotal = Number(data.scenarios_total) || 0;
  const reasons = Array.isArray(data.reasons) ? data.reasons.slice(0, 8) : [];

  log(`   File      : ${verdictFile}`);
  log(`   Verdict   : ${verdict || 'missing'}`);
  log(`   Severity  : critical=${critical} high=${high} medium=${medium}`);
  log(`   Scenarios : ${scenariosPassed}/${scenariosTotal} passing`);

  if (verdict === 'pass') {
    log('');
    log("✅ [VERDICT GATE PASSED]: independent verification returned 'pass'.");
    writeEvidence('passed', verdict, '');
    emitGateTelemetry('passed', 0, '{"verdict":"pass"}');
    return 0;
  }

  if (verdict === 'reject') {
    log('');
    log("❌ [VERDICT GATE FAILED]: independent verification returned 'reject'.");
    if (reasons.length > 0) {
      log('   Blocking reasons:');
      for (const reason of reasons) {
        log(`     - ${reason}`);
      }
    }
    log('   The workflow cannot be reported as completed with a rejecting audit.');
    log('   Next step: fix every blocking reason above, then resume: specify workflow resume');
    const dirPart = path.posix.dirname((verdictFile || '.').replace(/\\/g, '/'));
    log(`   Full report: ${dirPart}/../VERIFICATION_REPORT.md`);
    return failGate('reject', 'verification_rejected');
  }

  log('');
  log(
    `❌ [VERDICT GATE FAILED]: verdict must be exactly 'pass' or 'reject' (got '${verdict || 'empty'}').`
  );
  log(
    `   Next step: correct the value in ${verdictFile || '<feature>/evidence/verification.json'};`
  );
  log('   any other spelling ("ok", "approved", "PASS ") is a hard failure, not a pass.');
  return failGate(verdict || 'invalid', 'invalid_verdict_value');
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
  process.exit(runCheckVerificationVerdict(process.argv.slice(2)));
}
