#!/usr/bin/env node
/**
 * emit-telemetry.mjs — Structured Telemetry & Observability Emitter for Spec Kit Gates.
 *
 * Appends structured JSONL events to `.specify/telemetry.jsonl` (or `--file`),
 * imports workflow step provenance from active `state.json` (`--import-state`),
 * and renders formatted execution summaries (`--summary`).
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

export const HELP_TEXT = `Usage: emit-telemetry.sh [options]

Structured Telemetry & Observability Emitter for Spec Kit Quality Gates.

Options:
  --help                  Show this help message
  --event=<name>          Event name (default: gate_execution)
  --gate=<name>           Gate name (e.g. check-quality-gate, check-contracts)
  --step=<name>           Workflow step id that produced the event (defaults to --gate)
  --role=<role>           Role/persona that executed the step (default: none)
  --model=<name>          AI model used for the step (default: none)
  --agent=<name>          Integration process that executed the step
                          (default: none; e.g. pi, claude, antigravity)
  --subagent=<name>       Role/persona assigned to the step (default: none).
                          Alias: --role=<name>
  --status=<status>       Status (passed, failed, skipped, tripped, reset, healthy)
  --duration-ms=<N>       Duration of gate execution in milliseconds
  --exit-code=<N>         Process exit code (default: 0)
  --scope=<path>          Feature slice / scope directory
  --feature-dir=<path>    Target feature directory (e.g. specs/001-feature)
  --evidence-file=<path>  Path to generated evidence file
  --details=<json>        Additional JSON payload with metrics
  --file=<path>           Target telemetry log file (default: .specify/telemetry.jsonl)
  --import-state[=<path>] Import every workflow step from a run state.json (with
                          model, subagent, role and duration) as step_execution
                          events. Without a path it resolves the active run from
                          SPECIFY_RUN_ID/SPECKIT_RUN_ID or the most recent run
                          under .specify/workflows/runs/.
  --run-id=<id>           Workflow run id used to resolve state.json
  --summary               Display a formatted summary table of recent telemetry events
`;

function isoNoMillis(ms) {
  const d = ms !== undefined ? new Date(ms) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function statMtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function isTemplateValue(value) {
  return typeof value === 'string' && (value.includes('{{') || value.includes('{%'));
}

function resolveProvenance(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  if (!text || isTemplateValue(text)) return fallback;
  return text;
}

export function parseTelemetryArgs(argv, cwd = process.cwd(), env = process.env) {
  const opts = {
    help: false,
    eventName: 'gate_execution',
    gateName: '',
    stepName: '',
    agentName: '',
    modelName: '',
    subagentName: '',
    status: 'passed',
    durationMs: '0',
    exitCode: '0',
    scopeDir: '',
    featureDir: '',
    evidenceFile: '',
    detailsJson: '',
    targetFile: '',
    runId: '',
    stateFile: '',
    importState: false,
    showSummary: false,
  };

  for (const arg of argv) {
    if (arg === '--help') opts.help = true;
    else if (arg.startsWith('--event=')) opts.eventName = arg.slice('--event='.length);
    else if (arg.startsWith('--gate=')) opts.gateName = arg.slice('--gate='.length);
    else if (arg.startsWith('--step=')) opts.stepName = arg.slice('--step='.length);
    else if (arg.startsWith('--role=')) opts.subagentName = arg.slice('--role='.length);
    else if (arg.startsWith('--agent=')) opts.agentName = arg.slice('--agent='.length);
    else if (arg.startsWith('--model=')) opts.modelName = arg.slice('--model='.length);
    else if (arg.startsWith('--subagent=')) opts.subagentName = arg.slice('--subagent='.length);
    else if (arg.startsWith('--status=')) opts.status = arg.slice('--status='.length);
    else if (arg.startsWith('--duration-ms=')) {
      opts.durationMs = arg.slice('--duration-ms='.length);
    } else if (arg.startsWith('--exit-code=')) opts.exitCode = arg.slice('--exit-code='.length);
    else if (arg.startsWith('--scope=')) opts.scopeDir = arg.slice('--scope='.length);
    else if (arg.startsWith('--feature-dir=')) {
      opts.featureDir = arg.slice('--feature-dir='.length);
    } else if (arg.startsWith('--evidence-file=')) {
      opts.evidenceFile = arg.slice('--evidence-file='.length);
    } else if (arg.startsWith('--details=')) opts.detailsJson = arg.slice('--details='.length);
    else if (arg.startsWith('--file=')) opts.targetFile = arg.slice('--file='.length);
    else if (arg.startsWith('--state=')) opts.stateFile = arg.slice('--state='.length);
    else if (arg.startsWith('--run-id=')) opts.runId = arg.slice('--run-id='.length);
    else if (arg === '--import-state') opts.importState = true;
    else if (arg.startsWith('--import-state=')) {
      opts.importState = true;
      opts.stateFile = arg.slice('--import-state='.length);
    } else if (arg === '--summary') opts.showSummary = true;
  }

  if (!opts.targetFile) {
    if (env.SPECIFY_TELEMETRY_FILE) {
      opts.targetFile = env.SPECIFY_TELEMETRY_FILE;
    } else if (
      fs.existsSync(path.join(cwd, '.specify')) &&
      fs.statSync(path.join(cwd, '.specify')).isDirectory()
    ) {
      opts.targetFile = '.specify/telemetry.jsonl';
    } else {
      opts.targetFile = path.join(env.TMPDIR || os.tmpdir(), 'speckit-telemetry.jsonl');
    }
  }

  if (opts.stateFile) opts.importState = true;
  if (!opts.stepName && opts.gateName) opts.stepName = opts.gateName;
  if (!opts.modelName && env.SPECIFY_MODEL) opts.modelName = env.SPECIFY_MODEL;
  if (!opts.subagentName && env.SPECIFY_SUBAGENT) opts.subagentName = env.SPECIFY_SUBAGENT;
  if (!opts.agentName && env.SPECIFY_AGENT) opts.agentName = env.SPECIFY_AGENT;
  if (!opts.subagentName && env.SPECIFY_ROLE) opts.subagentName = env.SPECIFY_ROLE;
  if (!opts.runId && env.SPECIFY_RUN_ID) opts.runId = env.SPECIFY_RUN_ID;
  if (!opts.runId && env.SPECKIT_RUN_ID) opts.runId = env.SPECKIT_RUN_ID;

  if (!opts.stepName) opts.stepName = 'none';
  if (!opts.agentName) opts.agentName = 'none';
  if (!opts.modelName) opts.modelName = 'none';
  if (!opts.subagentName) opts.subagentName = 'none';

  return opts;
}

function importStateSteps(absTargetFile, stateArg, runIdArg, cwd, errLog) {
  const resolveStatePath = () => {
    if (stateArg) {
      return path.isAbsolute(stateArg) ? stateArg : path.join(cwd, stateArg);
    }
    const runsRoot = path.join(cwd, '.specify', 'workflows', 'runs');
    let dirs = [];
    try {
      dirs = fs.readdirSync(runsRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      return null;
    }
    const candidates = [];
    for (const dir of dirs) {
      const statePath = path.join(runsRoot, dir.name, 'state.json');
      if (!fs.existsSync(statePath)) continue;
      const state = readJsonSafe(statePath);
      if (!state) continue;
      if (runIdArg && state.run_id !== runIdArg && dir.name !== runIdArg) continue;
      candidates.push({ statePath, mtime: statMtime(statePath) });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.mtime - a.mtime);
    return candidates[0].statePath;
  };

  const statePath = resolveStatePath();
  if (!statePath) {
    if (runIdArg) {
      errLog(`ℹ️  emit-telemetry: no workflow state.json found for run '${runIdArg}'.`);
    }
    return;
  }
  if (!fs.existsSync(statePath)) {
    errLog(`ℹ️  emit-telemetry: state file not found at ${stateArg || statePath}.`);
    return;
  }

  const state = readJsonSafe(statePath);
  if (!state || typeof state.step_results !== 'object' || state.step_results === null) {
    errLog(`ℹ️  emit-telemetry: state file at ${stateArg || statePath} has no step_results.`);
    return;
  }

  const runDir = path.dirname(statePath);

  // Extract ROLE: per step from workflow.yml snapshot
  const roles = {};
  try {
    const yamlText = fs.readFileSync(path.join(runDir, 'workflow.yml'), 'utf8');
    const stepIds = [
      ...yamlText.matchAll(/^\s*-\s+id:\s*["']?([A-Za-z0-9_.:-]+)["']?/gm),
    ].map((match) => ({ id: match[1], index: match.index }));
    for (const match of yamlText.matchAll(/ROLE:\s*([^\\\n"']+)/g)) {
      const owner = [...stepIds].reverse().find((entry) => entry.index < match.index);
      if (!owner || roles[owner.id]) continue;
      const role = match[1].replace(/\s+/g, ' ').trim();
      if (role) roles[owner.id] = role;
    }
  } catch {
    // workflow snapshot optional
  }

  // Per-step durations from log.jsonl
  const durations = {};
  const lastTimestamp = {};
  const open = {};
  try {
    const logText = fs.readFileSync(path.join(runDir, 'log.jsonl'), 'utf8');
    for (const line of logText.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const stepId = event.step_id;
      const ts = Date.parse(event.timestamp);
      if (!stepId || Number.isNaN(ts)) continue;
      if (event.event === 'step_started') {
        open[stepId] = ts;
      } else if (event.event === 'step_completed' || event.event === 'step_failed') {
        if (open[stepId] !== undefined) {
          durations[stepId] = (durations[stepId] || 0) + (ts - open[stepId]);
          delete open[stepId];
        }
        lastTimestamp[stepId] = Math.max(lastTimestamp[stepId] || 0, ts);
      }
    }
  } catch {
    // run log optional
  }

  const fallbackTs = Date.parse(state.updated_at) || Date.now();
  const records = [];

  for (const [stepId, step] of Object.entries(state.step_results)) {
    if (!step || typeof step !== 'object') continue;
    const aiStep = step.type === 'prompt' || step.type === 'command';
    const record = {
      timestamp: isoNoMillis(lastTimestamp[stepId] || fallbackTs),
      event: 'step_execution',
      run_id: state.run_id || path.basename(runDir),
      ...(state.workflow_id ? { workflow_id: state.workflow_id } : {}),
      step: stepId,
      step_type: step.type || 'unknown',
      agent: resolveProvenance(step.integration, aiStep ? 'auto' : 'none'),
      model: resolveProvenance(step.model, aiStep ? 'integration-default' : 'none'),
      subagent: roles[stepId] || 'none',
      status: step.status || 'unknown',
      duration_ms: Math.round(durations[stepId] || 0),
    };
    if (step.output && Number.isFinite(step.output.exit_code)) {
      record.exit_code = step.output.exit_code;
    }
    if (step.error) record.error = step.error;
    records.push(record);
  }

  if (records.length === 0) return;

  let lines = [];
  try {
    lines = fs
      .readFileSync(absTargetFile, 'utf8')
      .split('\n')
      .filter((l) => l.trim());
  } catch {
    lines = [];
  }

  const importedSteps = new Set(records.map((r) => r.step));
  const kept = lines.filter((line) => {
    try {
      const entry = JSON.parse(line);
      return !(
        entry.event === 'step_execution' &&
        (entry.run_id || '') === (records[0].run_id || '') &&
        importedSteps.has(entry.step)
      );
    } catch {
      return true;
    }
  });

  const payload = `${kept.concat(records.map((r) => JSON.stringify(r))).join('\n')}\n`;
  fs.mkdirSync(path.dirname(absTargetFile), { recursive: true });
  fs.writeFileSync(absTargetFile, payload, 'utf8');
  errLog(
    `ℹ️  emit-telemetry: imported ${records.length} workflow step(s) from run ${records[0].run_id}.`
  );
}

function resolveProjectDefaults(cwd) {
  const defaults = { agent: '', model: '' };
  const integration = readJsonSafe(path.join(cwd, '.specify', 'integration.json'));
  if (integration) {
    defaults.agent = integration.integration || integration.default_integration || '';
  }

  let newest = null;
  try {
    const runsRoot = path.join(cwd, '.specify', 'workflows', 'runs');
    for (const name of fs.readdirSync(runsRoot)) {
      const file = path.join(runsRoot, name, 'state.json');
      try {
        const stat = fs.statSync(file);
        if (!newest || stat.mtimeMs > newest.mtime) newest = { file, mtime: stat.mtimeMs };
      } catch {
        // skip
      }
    }
  } catch {
    // no runs dir
  }

  if (newest) {
    const state = readJsonSafe(newest.file);
    const steps = state && state.step_results ? Object.values(state.step_results) : [];
    for (const step of steps) {
      if (!step || (step.type !== 'prompt' && step.type !== 'command')) continue;
      if (!defaults.agent && step.integration && !isTemplateValue(step.integration)) {
        defaults.agent = step.integration;
      }
      if (!defaults.model && step.model && !isTemplateValue(step.model)) {
        defaults.model = step.model;
      }
    }
  }

  if (!defaults.model && defaults.agent) defaults.model = 'integration-default';
  return defaults;
}

export function runEmitTelemetry(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    log = (line) => console.log(line),
    errLog = (line) => console.error(line),
  } = {}
) {
  const opts = parseTelemetryArgs(argv, cwd, env);
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const absTargetFile = path.isAbsolute(opts.targetFile)
    ? opts.targetFile
    : path.join(cwd, opts.targetFile);

  try {
    fs.mkdirSync(path.dirname(absTargetFile), { recursive: true });
  } catch {
    // ignore read-only parent
  }

  if (opts.importState) {
    importStateSteps(absTargetFile, opts.stateFile, opts.runId, cwd, errLog);

    if (
      !opts.showSummary &&
      !opts.gateName &&
      opts.eventName === 'gate_execution' &&
      !opts.scopeDir &&
      !opts.featureDir &&
      !opts.evidenceFile &&
      !opts.detailsJson
    ) {
      return 0;
    }
  }

  if (opts.showSummary) {
    let raw = '';
    try {
      raw = fs.readFileSync(absTargetFile, 'utf8');
    } catch {
      raw = '';
    }
    if (!raw.trim()) {
      log(`ℹ️  No telemetry events recorded yet in: ${opts.targetFile}`);
      return 0;
    }

    const sep = '='.repeat(118);
    const dash = '-'.repeat(118);
    const clip = (value, width) => {
      const text = String(
        value === undefined || value === null || value === '' ? 'none' : value
      );
      return text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width);
    };

    log(sep);
    log(`[TELEMETRY SUMMARY] Recorded Steps & Gate Executions (${opts.targetFile})`);
    log(sep);
    log(
      [
        clip('TIMESTAMP', 19),
        clip('STEP', 22),
        clip('AGENT', 14),
        clip('MODEL', 20),
        clip('SUBAGENT', 26),
        clip('STATUS', 9),
        clip('DURATION', 9),
      ].join(' | ')
    );
    log(dash);

    for (const line of raw.trim().split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        const time = String(entry.timestamp || '')
          .replace('T', ' ')
          .replace('Z', '');
        const step = entry.step || entry.gate || entry.event || 'unknown';
        const status = entry.status || 'unknown';
        const duration = `${entry.duration_ms || 0}ms`;
        log(
          [
            clip(time, 19),
            clip(step, 22),
            clip(entry.agent || 'none', 14),
            clip(entry.model || 'none', 20),
            clip(entry.subagent || 'none', 26),
            clip(status, 9),
            clip(duration, 9),
          ].join(' | ')
        );
      } catch {
        // skip malformed line
      }
    }
    log(sep);
    return 0;
  }

  const timestamp = isoNoMillis();
  let details = {};
  if (opts.detailsJson) {
    try {
      details = JSON.parse(opts.detailsJson);
    } catch {
      details = {};
    }
  }

  let resolvedAgent = opts.agentName;
  let resolvedModel = opts.modelName;
  if (
    opts.eventName !== 'step_execution' &&
    (!resolvedAgent || resolvedAgent === 'none' || !resolvedModel || resolvedModel === 'none')
  ) {
    const defaults = resolveProjectDefaults(cwd);
    if ((!resolvedAgent || resolvedAgent === 'none') && defaults.agent) {
      resolvedAgent = defaults.agent;
    }
    if ((!resolvedModel || resolvedModel === 'none') && defaults.model) {
      resolvedModel = defaults.model;
    }
  }

  const record = {
    timestamp,
    event: opts.eventName,
    ...(opts.gateName ? { gate: opts.gateName } : {}),
    ...(opts.stepName ? { step: opts.stepName } : {}),
    agent: resolvedAgent,
    model: resolvedModel,
    subagent: opts.subagentName,
    status: opts.status,
    duration_ms: Number(opts.durationMs) || 0,
    exit_code: Number(opts.exitCode) || 0,
    ...(opts.scopeDir ? { scope: opts.scopeDir } : {}),
    ...(opts.featureDir ? { feature_dir: opts.featureDir } : {}),
    ...(opts.evidenceFile ? { evidence_file: opts.evidenceFile } : {}),
    ...(details && Object.keys(details).length > 0 ? { details } : {}),
  };

  try {
    fs.appendFileSync(absTargetFile, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // ignore read-only fs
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
  process.exit(runEmitTelemetry(process.argv.slice(2)));
}
