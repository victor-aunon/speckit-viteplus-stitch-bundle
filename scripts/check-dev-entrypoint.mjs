#!/usr/bin/env node
/**
 * check-dev-entrypoint.mjs — Runtime Entrypoint Contract Gate.
 *
 * Verifies the feature's declared runtime contract (`specs/<feature>/runtime.json`):
 *   - `kind: "http"` starts the declared command in its own process group, probes
 *     `http://127.0.0.1:<port><readiness>` directly via `node:http` (bypassing any
 *     ambient `HTTP_PROXY`), refuses pre-occupied ports, and requires HTTP 2xx.
 *   - `kind: "none"` requires an explicit `reason` and validates that `package.json`
 *     neither points `dev:api`/`start:api` at a missing file nor leaves a dead
 *     `vp dev` built-in in a headless project.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  resolveActiveFeatureDir,
  writeEvidenceWithHistory,
  emitTelemetry,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SCRIPT_DIR = path.dirname(__filename);

export const HELP_TEXT = `Usage: check-dev-entrypoint.sh [options]

Verifies the feature's declared runtime contract (specs/<feature>/runtime.json).

Options:
  --help                  Show this help message
  --runtime=<path>        Runtime contract file (default: <feature-dir>/runtime.json)
  --feature-dir=<path>    Feature directory (default: newest specs/* directory)
  --require-contract      Fail when the feature has no runtime.json (non-UI features)
  --cmd=<command>         Override runtime.command
  --port=<N>              Port the runtime must answer on (overrides runtime.port)
  --path=<path>           Readiness path (overrides runtime.readiness; default: /health)
  --url=<base-url>        Base URL without port (default: http://127.0.0.1)
  --timeout=<seconds>     Readiness timeout before failing (default: 30)
  --evidence-dir=<path>   Directory to write machine evidence JSON (default: <feature-dir>/evidence)
  --dry-run               Print the resolved contract without starting anything

Environment variables:
  DEV_ENTRYPOINT_PORT     Port override (lower precedence than --port)
  DEV_ENTRYPOINT_CMD      Command override (lower precedence than --cmd)

Runtime contract (specs/<feature>/runtime.json):
  {
    "kind": "http",
    "command": "npm run dev:api",
    "port": 3000,
    "readiness": "/health"
  }
  { "kind": "none", "reason": "domain-only feature" }

Exit Codes:
  0                       Runtime contract satisfied (or skipped with a reason)
  1                       Contract violation (missing contract, no HTTP, wrong status)
  2                       Environment problem (missing node/curl, port already in use)
`;

const VITE_BUILTIN_REGEX =
  /(^|[^A-Za-z0-9_-])(vp|vite|vite-plus)\s+(dev|preview|serve)(\s|$)|(^|[^A-Za-z0-9_-])(vite|vp|vite-plus)\s*$/;
const DEV_SERVER_REGEX =
  /(^|[^A-Za-z0-9_-])(vp|vpr|npm|pnpm|yarn|bun)\s+run\s+dev(\s|$)|(^|[^A-Za-z0-9_-])(next|nuxt|astro|remix|svelte-kit)\s+(dev|start)(\s|$)/;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Direct HTTP GET probe (`agent: false`, zero `HTTP_PROXY` interference).
 * Resolves to numeric HTTP status code (`200`, `404`, ...) or `0` on connection/timeout error.
 */
function probeHttpStatus(targetUrl, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      resolve(0);
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (code) => {
      if (!settled) {
        settled = true;
        resolve(code);
      }
    };

    const req = client.request(
      parsed,
      { method: 'GET', agent: false, timeout: timeoutMs },
      (res) => {
        res.resume();
        finish(res.statusCode || 0);
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish(0);
    });
    req.on('error', () => {
      finish(0);
    });
    req.end();
  });
}

function inspectHeadlessManifestProblems(cwd) {
  const pkgPath = path.join(cwd, 'package.json');
  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch {
    return [];
  }

  const scripts = pkg.scripts || {};
  const problems = [];

  const entryFiles = (command) =>
    String(command)
      .split(/\s+/)
      .filter((token) => !token.startsWith('-') && /\.(c|m)?[jt]sx?$/.test(token));

  for (const name of ['dev:api', 'start:api']) {
    const command = scripts[name];
    if (!command) continue;
    for (const file of entryFiles(command)) {
      if (fs.existsSync(path.join(cwd, file))) continue;
      problems.push(
        `package.json declares "${name}": "${command}" but ${file} does not exist.`
      );
      problems.push(
        'A kind:none feature starts no process: delete the script, or declare the runtime with kind:http if it really serves HTTP.'
      );
    }
  }

  const viteBuiltin = /(^|\s)(vp|vite|vite-plus)\s+(dev|serve|preview)(\s|$)/;
  const hasJsx = (() => {
    const pending = [path.join(cwd, 'src')];
    let visited = 0;
    while (pending.length && visited < 2000) {
      const dir = pending.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        visited += 1;
        if (entry.isDirectory()) {
          if (!['node_modules', 'dist', 'build', '.git'].includes(entry.name)) {
            pending.push(path.join(dir, entry.name));
          }
        } else if (/\.(tsx|jsx)$/.test(entry.name)) {
          return true;
        }
      }
    }
    return false;
  })();

  const hasUi =
    fs.existsSync(path.join(cwd, 'index.html')) ||
    fs.existsSync(path.join(cwd, 'src/components')) ||
    fs.existsSync(path.join(cwd, 'src/App.tsx')) ||
    fs.existsSync(path.join(cwd, 'src/App.jsx')) ||
    hasJsx;

  if (viteBuiltin.test(String(scripts.dev || '')) && !hasUi) {
    problems.push(
      `package.json declares "dev": "${scripts.dev}" but this project has no Vite UI (no index.html, no src/components, no React).`
    );
    problems.push(
      'That command only boots the Vite dev server, which answers 404 on / for a headless project: remove it.'
    );
    problems.push('Remove it with: npm pkg delete scripts.dev');
    problems.push(
      'An API entrypoint belongs in its own script (dev:api) plus runtime.json with kind:http.'
    );
  }

  return problems;
}

async function terminateServerTree(child, isAlive) {
  if (!child || !child.pid || !isAlive()) return;
  const pid = child.pid;

  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already dead
    }
  }

  for (let i = 0; i < 10; i += 1) {
    if (!isAlive()) return;
    await sleep(200);
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already dead
    }
  }
}

export async function runCheckDevEntrypoint(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    scriptDir = DEFAULT_SCRIPT_DIR,
    log = (line) => console.log(line),
  } = {}
) {
  let runtimeFile = '';
  let featureDir = '';
  let requireContract = false;
  let devCmd = env.DEV_ENTRYPOINT_CMD || '';
  let portRaw = '';
  let readyPath = '';
  let baseUrl = 'http://127.0.0.1';
  let timeoutSec = 30;
  let evidenceDir = '';
  let dryRun = false;

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--runtime=')) runtimeFile = arg.slice('--runtime='.length);
    else if (arg.startsWith('--feature-dir=')) featureDir = arg.slice('--feature-dir='.length);
    else if (arg === '--require-contract') requireContract = true;
    else if (arg.startsWith('--cmd=')) devCmd = arg.slice('--cmd='.length);
    else if (arg.startsWith('--port=')) portRaw = arg.slice('--port='.length);
    else if (arg.startsWith('--path=')) readyPath = arg.slice('--path='.length);
    else if (arg.startsWith('--url=')) baseUrl = arg.slice('--url='.length);
    else if (arg.startsWith('--timeout=')) {
      const parsed = Number.parseFloat(arg.slice('--timeout='.length));
      if (Number.isFinite(parsed) && parsed > 0) timeoutSec = parsed;
    } else if (arg.startsWith('--evidence-dir=')) {
      evidenceDir = arg.slice('--evidence-dir='.length);
    } else if (arg === '--dry-run') dryRun = true;
  }

  if (!portRaw && env.DEV_ENTRYPOINT_PORT) {
    portRaw = env.DEV_ENTRYPOINT_PORT;
  }

  if (!featureDir && !runtimeFile) {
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
  if (!runtimeFile && featureDir) {
    runtimeFile = `${featureDir}/runtime.json`;
  }
  if (!evidenceDir && featureDir) {
    const absFeature = path.isAbsolute(featureDir) ? featureDir : path.join(cwd, featureDir);
    if (fs.existsSync(absFeature) && fs.statSync(absFeature).isDirectory()) {
      evidenceDir = `${featureDir}/evidence`;
    }
  }

  const startTimeMs = Date.now();
  let kind = '';
  let targetUrl = '';

  const emitGateTelemetry = (status, code) => {
    const durMs = Math.max(0, Date.now() - startTimeMs);
    const args = [
      '--gate=check-dev-entrypoint',
      `--status=${status}`,
      `--duration-ms=${durMs}`,
      `--exit-code=${code}`,
    ];
    if (featureDir) args.push(`--feature-dir=${featureDir}`);
    if (evidenceDir) args.push(`--evidence-file=${evidenceDir}/runtime-entrypoint.json`);
    emitTelemetry(scriptDir, args, { cwd, env });
  };

  const writeEvidence = (status, reason, httpStatus, declaredKind) => {
    if (!evidenceDir) return;
    const outPath = path.isAbsolute(evidenceDir)
      ? path.join(evidenceDir, 'runtime-entrypoint.json')
      : path.join(cwd, evidenceDir, 'runtime-entrypoint.json');

    writeEvidenceWithHistory(
      outPath,
      {
        gate: 'check-dev-entrypoint',
        status,
        metrics: {
          ...(declaredKind ? { kind: declaredKind } : {}),
          ...(runtimeFile ? { contract: runtimeFile } : {}),
          ...(devCmd ? { command: devCmd } : {}),
          port: Number(portRaw) || 0,
          ...(targetUrl ? { url: targetUrl } : {}),
          ...(httpStatus ? { http_status: Number(httpStatus) || undefined } : {}),
          ...(reason ? { reason } : {}),
        },
        evidence_type: 'runtime_entrypoint_contract',
      },
      ['timestamp', 'previous_status']
    );
  };

  const fail = (message, ...extraLines) => {
    log('');
    log(`❌ [RUNTIME ENTRYPOINT GATE FAILED]: ${message}`);
    for (const line of extraLines) {
      log(`   ${line}`);
    }
    writeEvidence('failed', message, '', kind);
    emitGateTelemetry('failed', 1);
    return 1;
  };

  log('======================================================================');
  log("[RUNTIME ENTRYPOINT GATE] Verifying the feature's declared runtime");
  log('======================================================================');

  const absRuntimeFile = runtimeFile
    ? path.isAbsolute(runtimeFile)
      ? runtimeFile
      : path.join(cwd, runtimeFile)
    : '';

  let contractData = {};
  if (absRuntimeFile && fs.existsSync(absRuntimeFile)) {
    log(`✓ Runtime contract: ${runtimeFile}`);
    try {
      contractData = JSON.parse(fs.readFileSync(absRuntimeFile, 'utf8')) || {};
    } catch {
      contractData = {};
    }
    kind = contractData.kind !== undefined && contractData.kind !== null ? String(contractData.kind) : '';
    if (!kind) {
      return fail(
        `the runtime contract declares no 'kind' (${runtimeFile}).`,
        'Use "kind": "http" with command/port/readiness, or "kind": "none" with a reason.'
      );
    }
  } else {
    log(`ℹ️  No runtime contract found at ${runtimeFile || '<no specs directory>'}.`);
    if (requireContract) {
      return fail(
        'this feature must declare its runtime contract and none was found.',
        `Create ${runtimeFile || 'specs/<feature>/runtime.json'} from .specify/templates/runtime.json.tmpl:`,
        '  {"kind":"http","command":"npm run dev:api","port":3000,"readiness":"/health"}',
        '  {"kind":"none","reason":"domain-only feature, no runtime entrypoint"}',
        "Declaring the entrypoint in package.json as 'dev:api' keeps the project's",
        "'dev' script (Vite/React) untouched."
      );
    }
    log('✓ Nothing declared, nothing to verify (status: skipped).');
    writeEvidence('skipped', 'no_runtime_contract', '', '');
    emitGateTelemetry('skipped', 0);
    return 0;
  }

  log(`✓ Declared kind: ${kind}`);

  if (kind === 'none') {
    const reason =
      contractData.reason !== undefined && contractData.reason !== null
        ? String(contractData.reason)
        : '';
    if (!reason) {
      return fail(
        `"kind": "none" requires a "reason" (${runtimeFile}).`,
        'State why the feature has no runtime entrypoint so the auditor can check it.'
      );
    }

    const problems = inspectHeadlessManifestProblems(cwd);
    if (problems.length > 0) {
      const [firstProblem, ...rest] = problems;
      log('');
      log(`❌ [RUNTIME ENTRYPOINT GATE FAILED]: ${firstProblem}`);
      for (const line of rest) {
        if (line) log(`   ${line}`);
      }
      writeEvidence('failed', firstProblem, '', kind);
      emitGateTelemetry('failed', 1);
      return 1;
    }

    log(`✓ No runtime entrypoint declared: ${reason}`);
    writeEvidence('skipped', `kind_none: ${reason}`, '', kind);
    emitGateTelemetry('skipped', 0);
    return 0;
  }

  if (kind !== 'http') {
    return fail(
      `unsupported runtime kind '${kind}' (${runtimeFile}).`,
      "Supported kinds: 'http' (HTTP server) and 'none' (no runtime entrypoint)."
    );
  }

  if (!devCmd && contractData.command !== undefined && contractData.command !== null) {
    devCmd = String(contractData.command);
  }
  if (!readyPath && contractData.readiness !== undefined && contractData.readiness !== null) {
    readyPath = String(contractData.readiness);
  }

  if (!devCmd) {
    return fail(
      `"kind": "http" requires a "command" (${runtimeFile}).`,
      'Point it at the API entrypoint, not the UI dev server.',
      'Example: {"kind":"http","command":"npm run dev:api","port":3000,"readiness":"/health"}'
    );
  }

  let portSource = 'contract';
  if (portRaw) {
    portSource = 'flag';
  } else if (contractData.port !== undefined && contractData.port !== null) {
    portRaw = String(contractData.port);
  }

  if (!portRaw) {
    return fail(
      `"kind": "http" requires a "port" (${runtimeFile}).`,
      'Declare the same port your typed env config exports (src/config/env.ts),',
      'or pass --port=<N> for an ad-hoc verification.',
      'Example: {"kind":"http","command":"npm run dev:api","port":3000,"readiness":"/health"}'
    );
  }

  const portNum = Number.parseInt(portRaw, 10);
  if (!/^\d+$/.test(portRaw) || portNum < 1 || portNum > 65535) {
    return fail(
      `invalid port '${portRaw}' in the runtime contract (${runtimeFile}).`,
      'Expected an integer between 1 and 65535.'
    );
  }

  if (!readyPath) readyPath = '/health';
  if (!readyPath.startsWith('/')) readyPath = `/${readyPath}`;
  targetUrl = `${baseUrl}:${portNum}${readyPath}`;

  log(`✓ Runtime command: ${devCmd}`);
  log(`✓ Resolved port: ${portNum} (source: ${portSource})`);
  log(`✓ Readiness URL: ${targetUrl} (timeout: ${timeoutSec}s)`);

  if (VITE_BUILTIN_REGEX.test(devCmd)) {
    return fail(
      `the runtime contract points at a Vite built-in command: "${devCmd}".`,
      '`vp dev` always starts the built-in Vite dev server and ignores package.json',
      'scripts, so it can never serve the API of a non-Vite project.',
      'Declare the API entrypoint instead ("npm run dev:api" with a dev:api script,',
      'or "vp run dev", which delegates to your own dev script).'
    );
  }

  if (readyPath === '/' && DEV_SERVER_REGEX.test(devCmd)) {
    return fail(
      `readiness path "/" is not acceptable for a dev-server runtime: "${devCmd}".`,
      'A frontend dev server answers 200 on / no matter what the API does, so the',
      'probe would pass without proving anything about the feature.',
      'Declare a real API path (for example "/health" or "/api/health").'
    );
  }

  if (dryRun) {
    log('✓ [RUNTIME ENTRYPOINT GATE]: Dry run completed successfully. Nothing was started.');
    emitGateTelemetry('passed', 0);
    return 0;
  }

  // Pre-flight integrity check: refuse to certify an already-running process
  const preExisting = await probeHttpStatus(targetUrl, 1000);
  if (preExisting !== 0) {
    log(`❌ [RUNTIME ENTRYPOINT GATE ERROR]: something already answers on ${targetUrl}.`);
    log('   The gate will not certify a process it did not start. Stop it and re-run:');
    log(`     lsof -ti tcp:${portNum} | xargs kill`);
    emitGateTelemetry('failed', 2);
    return 2;
  }

  const logFile = path.join(
    os.tmpdir(),
    `speckit-runtime-entrypoint-${process.pid}-${Date.now()}.log`
  );
  const logFd = fs.openSync(logFile, 'w');

  log('');
  log(`Starting declared runtime: ${devCmd}`);

  const shellCmd = process.platform === 'win32' ? 'cmd.exe' : 'sh';
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', devCmd] : ['-c', devCmd];

  let exited = false;
  const child = spawn(shellCmd, shellArgs, {
    cwd,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);

  child.on('exit', () => {
    exited = true;
  });
  child.on('error', () => {
    exited = true;
  });
  child.unref();

  const isAlive = () => !exited;

  const dumpLog = () => {
    log('');
    log('--- runtime output (tail) ---');
    try {
      const tail = fs.readFileSync(logFile, 'utf8').split(/\r?\n/);
      if (tail.at(-1) === '') tail.pop();
      for (const line of tail.slice(-25)) log(line);
    } catch {
      // ignore
    }
    log('-----------------------------');
  };

  let httpStatus = 0;
  const deadline = Date.now() + timeoutSec * 1000;

  try {
    while (true) {
      httpStatus = await probeHttpStatus(targetUrl, 1000);
      if (httpStatus !== 0) break;
      if (!isAlive()) break;
      if (Date.now() >= deadline) break;
      await sleep(300);
    }

    if (!isAlive() && httpStatus === 0) {
      dumpLog();
      let logText = '';
      try {
        logText = fs.readFileSync(logFile, 'utf8');
      } catch {
        logText = '';
      }
      if (/EADDRINUSE|address already in use/i.test(logText)) {
        log(`❌ [RUNTIME ENTRYPOINT GATE ERROR]: port ${portNum} is already in use by another process.`);
        log(`   Release it and re-run: lsof -ti tcp:${portNum} | xargs kill`);
        emitGateTelemetry('failed', 2);
        return 2;
      }
      return fail(
        `"${devCmd}" exited before serving ${targetUrl}.`,
        'The declared runtime must stay in the foreground and serve HTTP.',
        'Install dependencies first (npm install) and check the log above.'
      );
    }

    if (httpStatus >= 200 && httpStatus < 300) {
      log('');
      log(`✅ [RUNTIME ENTRYPOINT GATE PASSED]: ${devCmd} serves HTTP ${httpStatus} on ${targetUrl}`);
      log(`   Reproduce with: curl -i ${targetUrl}`);
      writeEvidence('passed', 'served', String(httpStatus), kind);
      emitGateTelemetry('passed', 0);
      return 0;
    }

    if (httpStatus === 0) {
      dumpLog();
      return fail(
        `${devCmd} did not answer on ${targetUrl} within ${timeoutSec}s.`,
        `The process is running but nothing listens on port ${portNum}.`,
        `Bind the server to the port declared in ${runtimeFile} (same value as src/config/env.ts).`,
        `Startup hint: ${devCmd}`
      );
    }

    dumpLog();
    return fail(
      `${devCmd} answered HTTP ${httpStatus} on ${targetUrl} (expected 2xx).`,
      'The readiness path declared in the contract must exist and succeed.'
    );
  } finally {
    await terminateServerTree(child, isAlive);
    try {
      fs.rmSync(logFile, { force: true });
    } catch {
      // ignore
    }
  }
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
  runCheckDevEntrypoint(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
