/**
 * gate-shared.mjs — single source of truth for constants and deterministic
 * helpers shared across viteplus-stitch quality gates and installer modules.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { runEmitTelemetry } from './emit-telemetry.mjs';

/**
 * Tooling, workflow, and vendored audit paths that autonomous agents may never
 * modify or reformat. Shared between check-blast-radius and check-quality-gate
 * so the two gates cannot drift.
 */
export const PROTECTED_PATTERNS = Object.freeze([
  '.specify/scripts/',
  '.specify/extensions.yml',
  '.specify/workflows/',
  '.specify/memory/',
  '.specify/templates/',
  'templates/guardrails.md',
  'vite.config.ts',
  'tests/design/',
  'playwright.design.config.ts',
]);

/**
 * App-shell and shared infrastructure paths outside any single feature slice
 * that a scoped feature run is legitimately allowed to touch.
 */
export const SHARED_SCOPE_PATTERNS = Object.freeze([
  'src/shared/*',
  'src/common/*',
  'src/config/*',
  'src/styles/*',
  'src/main.*',
  'src/App.*',
  'src/index.*',
  'src/app/layout.*',
  'src/app/page.*',
  'src/app/globals.css',
  'app/layout.*',
  'app/page.*',
  'app/globals.css',
]);

/** Matches Bash `[[ $candidate == $pattern ]]` where `*` crosses `/`. */
export function matchesBashGlob(candidate, pattern) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(candidate);
}

export function isProtectedPath(file) {
  const normalized = String(file).replace(/\\/g, '/');
  return PROTECTED_PATTERNS.some((pattern) => normalized.includes(pattern));
}

export function isInScopePath(candidate, scopeDir) {
  if (!scopeDir) return true;
  const normalized = String(candidate).replace(/\\/g, '/');
  const scopes = String(scopeDir)
    .split(',')
    .map((entry) => entry.trim().replace(/\\/g, '/'))
    .filter(Boolean);
  return scopes.some((scope) => normalized.startsWith(scope));
}

export function isSharedScopePath(candidate) {
  const normalized = String(candidate).replace(/\\/g, '/');
  return SHARED_SCOPE_PATTERNS.some((pattern) => matchesBashGlob(normalized, pattern));
}

function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Walks upwards from `startDir` until locating `.specify/`, `package.json`, or
 * `.git` (directory or worktree file). Falls back to `startDir`.
 */
export function resolveProjectRoot(startDir = process.cwd()) {
  let scanDir = path.resolve(startDir);
  while (true) {
    const hasSpecify =
      fs.existsSync(path.join(scanDir, '.specify')) &&
      fs.statSync(path.join(scanDir, '.specify')).isDirectory();
    const hasPackage =
      fs.existsSync(path.join(scanDir, 'package.json')) &&
      fs.statSync(path.join(scanDir, 'package.json')).isFile();
    const hasGit = fs.existsSync(path.join(scanDir, '.git'));
    if (hasSpecify || hasPackage || hasGit) {
      return scanDir;
    }
    const parent = path.dirname(scanDir);
    if (parent === scanDir) break;
    scanDir = parent;
  }
  return path.resolve(startDir);
}

/**
 * Determines whether `projectRoot` owns its own git repository or inherits an
 * unrelated ancestor repository (e.g. `$HOME`).
 */
export function resolveGitOwnership(projectRoot, env = process.env) {
  const probe = spawnSync('git', ['-C', projectRoot, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const gitToplevel = probe.status === 0 ? String(probe.stdout || '').trim() : '';
  if (!gitToplevel) {
    return { gitToplevel: '', gitOwned: false };
  }
  const gitOwned = safeRealpath(gitToplevel) === safeRealpath(projectRoot);
  return { gitToplevel, gitOwned };
}

/**
 * Parses `git status --porcelain --untracked-files=all -- .` into normalized
 * relative file paths (handling renames and quoted filenames).
 */
export function listGitModifiedFiles(projectRoot, env = process.env) {
  const res = spawnSync(
    'git',
    ['-C', projectRoot, 'status', '--porcelain', '--untracked-files=all', '--', '.'],
    {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }
  );
  if (res.status !== 0 || !res.stdout) return [];

  const files = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    let file = line.slice(3);
    const arrowIdx = file.indexOf(' -> ');
    if (arrowIdx !== -1) {
      file = file.slice(arrowIdx + 4);
    }
    if (file.startsWith('"') && file.endsWith('"')) {
      file = file.slice(1, -1);
    }
    if (file) files.push(file.replace(/\\/g, '/'));
  }
  return files;
}

/**
 * Resolves the active feature directory from explicit flag, `SPECIFY_FEATURE_DIR`,
 * or newest directory under `specs/` (lexicographic descending).
 */
export function resolveActiveFeatureDir(cwd, explicitFeatureDir = '', env = process.env) {
  if (explicitFeatureDir) return explicitFeatureDir;
  if (env.SPECIFY_FEATURE_DIR) return env.SPECIFY_FEATURE_DIR;
  const specsRoot = path.join(cwd, 'specs');
  if (!fs.existsSync(specsRoot)) return '';
  try {
    const dirs = fs
      .readdirSync(specsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `specs/${entry.name}`)
      .sort()
      .reverse();
    return dirs[0] || '';
  } catch {
    return '';
  }
}

/**
 * Writes trailing-newline formatted JSON evidence (Oxfmt compliant) and appends
 * a line to `<gate>.history.jsonl` ONLY when the gate state actually changed.
 */
export function writeEvidenceWithHistory(
  outPath,
  payload,
  excludedKeys = ['timestamp', 'previous_status', 'failure']
) {
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });

  let previousStatus;
  try {
    const prev = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (prev && prev.status) previousStatus = prev.status;
  } catch {
    // No readable prior snapshot
  }

  const data = {
    timestamp: payload.timestamp || new Date().toISOString(),
    ...payload,
    ...(previousStatus !== undefined ? { previous_status: previousStatus } : {}),
  };

  // Preserve clean key order when `gate` and `status` are provided:
  const ordered = {
    timestamp: data.timestamp,
    ...(data.gate !== undefined ? { gate: data.gate } : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.failed_step !== undefined ? { failed_step: data.failed_step } : {}),
    ...(previousStatus !== undefined ? { previous_status: previousStatus } : {}),
  };
  for (const [key, value] of Object.entries(data)) {
    if (!(key in ordered) && value !== undefined) {
      ordered[key] = value;
    }
  }

  const serialized = JSON.stringify(ordered, null, 2) + '\n';
  fs.writeFileSync(outPath, serialized, 'utf8');

  const historyPath = outPath.replace(/\.json$/, '.history.jsonl');
  const effectiveExcluded = new Set([...excludedKeys, 'cached', 'tree_fingerprint']);
  const comparable = (entry) => {
    const clone = { ...entry };
    for (const key of effectiveExcluded) {
      delete clone[key];
    }
    return JSON.stringify(clone);
  };

  let lastHistory = '';
  try {
    const lines = fs
      .readFileSync(historyPath, 'utf8')
      .split('\n')
      .filter(Boolean);
    if (lines.length > 0) lastHistory = lines[lines.length - 1];
  } catch {
    // First history entry
  }

  let changed = true;
  if (lastHistory) {
    try {
      changed = comparable(JSON.parse(lastHistory)) !== comparable(ordered);
    } catch {
      changed = true;
    }
  }

  if (changed) {
    fs.appendFileSync(historyPath, `${JSON.stringify(ordered)}\n`, 'utf8');
  }

  return ordered;
}

/** Checks if an executable exists on `env.PATH`. */
export function commandExists(bin, env = process.env) {
  const pathVar = env.PATH || '';
  const dirs = pathVar.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? ['', ...(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')]
      : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile() && (process.platform === 'win32' || (stat.mode & 0o111) > 0)) {
          return candidate;
        }
      } catch {
        // continue
      }
    }
  }
  return null;
}

/**
 * Executes a tool (`vp`, `npx`, `npm`, local bin, or shebang stub on Windows)
 * and captures combined stdout + stderr while streaming to stdout/stderr.
 */
export function runToolCapture(cmd, args, { cwd = process.cwd(), env = process.env } = {}) {
  let execCmd = cmd;
  let execArgs = args;
  let useShell = false;

  if (process.platform === 'win32') {
    const resolved =
      cmd.includes('/') || cmd.includes('\\')
        ? path.resolve(cwd, cmd)
        : commandExists(cmd, env);
    if (resolved && /\.(cmd|bat)$/i.test(resolved)) {
      execCmd = resolved;
      useShell = true;
    } else if (resolved && fs.existsSync(resolved)) {
      try {
        const head = fs.readFileSync(resolved, 'utf8').slice(0, 64);
        if (head.startsWith('#!')) {
          execCmd = commandExists('bash', env) || 'bash';
          execArgs = [resolved, ...args];
        }
      } catch {
        // ignore binary read error
      }
    }
  }

  const res = spawnSync(execCmd, execArgs, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: useShell,
  });

  // Preserve exact interleaved chunk ordering via `res.output` when available
  let combined = '';
  if (Array.isArray(res.output)) {
    for (const chunk of res.output) {
      if (chunk) combined += String(chunk);
    }
  } else {
    combined = `${res.stdout || ''}${res.stderr || ''}`;
  }

  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);

  const status = typeof res.status === 'number' ? res.status : 1;
  return { status, output: combined };
}

/** Best-effort helper to invoke telemetry in-process when `emit-telemetry.sh` is present alongside gates. */
export function emitTelemetry(scriptDir, args, { cwd = process.cwd(), env = process.env } = {}) {
  const emitter = path.join(scriptDir, 'emit-telemetry.sh');
  if (!fs.existsSync(emitter)) return;
  try {
    runEmitTelemetry(args, { cwd, env, log: () => {}, errLog: () => {} });
  } catch {
    // telemetry is never fatal
  }
}

/** Deterministic fallback state directory for circuit breaker outside `.specify`. */
export function resolveDefaultStateDir(cwd = process.cwd()) {
  const specifyDir = path.join(cwd, '.specify');
  if (fs.existsSync(specifyDir) && fs.statSync(specifyDir).isDirectory()) {
    return specifyDir;
  }
  const hash = crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 12);
  const fallback = path.join(os.tmpdir(), `speckit-cb-${hash}`);
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

const FRAMEWORK_CONFIG_PREFIXES = [
  ['next', 'next.config.'],
  ['nuxt', 'nuxt.config.'],
  ['astro', 'astro.config.'],
  ['remix', 'remix.config.'],
  ['sveltekit', 'svelte.config.'],
];

const FRAMEWORK_DEPS = [
  ['next', 'next'],
  ['nuxt', 'nuxt'],
  ['astro', 'astro'],
  ['@remix-run/dev', 'remix'],
  ['@sveltejs/kit', 'sveltekit'],
];

/**
 * Resolves the project's bundler/runtime framework.
 * Framework config file wins first; declared dependency in package.json is fallback.
 */
export function detectFramework(targetDir) {
  let entries = [];
  try {
    entries = fs.readdirSync(targetDir);
  } catch {
    return 'vite';
  }

  for (const [fwName, prefix] of FRAMEWORK_CONFIG_PREFIXES) {
    if (entries.some((name) => name.startsWith(prefix))) {
      return fwName;
    }
  }

  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const raw = fs.readFileSync(pkgPath, 'utf8');
      for (const [depName, fwName] of FRAMEWORK_DEPS) {
        const escaped = depName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`"${escaped}"\\s*:`).test(raw)) {
          return fwName;
        }
      }
    } catch {
      // ignore unreadable manifest
    }
  }

  return 'vite';
}

/**
 * Detects the project profile (`fullstack`, `react`, `api`, `vanilla`) when
 * `--profile` was not explicitly passed.
 */
export function detectProjectProfile(targetDir) {
  if (detectFramework(targetDir) !== 'vite') {
    return 'fullstack';
  }

  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const raw = fs.readFileSync(pkgPath, 'utf8');
      if (/"(react|@vitejs\/plugin-react|vue|svelte)"/.test(raw)) {
        return 'react';
      }
      if (
        /"name":\s*"[^"]*(api|service|server|backend)/.test(raw) ||
        /"(express|fastify|hono|koa|jsonwebtoken|cors)"/.test(raw)
      ) {
        return 'api';
      }
    } catch {
      // ignore
    }
  }

  if (
    fs.existsSync(path.join(targetDir, 'src/features')) &&
    !fs.existsSync(path.join(targetDir, 'src/components')) &&
    !fs.existsSync(path.join(targetDir, 'index.html'))
  ) {
    return 'api';
  }

  if (fs.existsSync(path.join(targetDir, 'index.html'))) {
    return 'vanilla';
  }

  return 'react';
}

const FINGERPRINT_EXCLUDES = Object.freeze([
  ':(exclude).specify/.repair-loop/**',
  ':(exclude).specify/.gate-cache/**',
  ':(exclude).specify/.circuit-breaker-state',
  ':(exclude).specify/telemetry.jsonl',
  ':(exclude).specify/workflows/runs/**',
  ':(exclude)specs/*/evidence/**',
  ':(exclude)specs/*/tasks.md',
  ':(exclude)specs/*/VERIFICATION_REPORT.md',
  ':(exclude)node_modules/**',
  ':(exclude)dist/**',
  ':(exclude)build/**',
  ':(exclude).next/**',
  ':(exclude).nuxt/**',
  ':(exclude).astro/**',
  ':(exclude).output/**',
  ':(exclude)out/**',
  ':(exclude)coverage/**',
  ':(exclude)test-results/**',
  ':(exclude)playwright-report/**',
  ':(exclude)tests/design/__snapshots__/**',
]);

/** True when `--no-cache` CLI flag or `SPECIFY_NO_GATE_CACHE=1|true` is active. */
export function isNoCacheRequested(argv = [], env = process.env) {
  if (Array.isArray(argv) && argv.includes('--no-cache')) return true;
  const raw = String(env.SPECIFY_NO_GATE_CACHE || '')
    .trim()
    .toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

/**
 * Computes a deterministic SHA-256 content fingerprint of the effective working tree
 * (HEAD commit, staged/unstaged binary diffs, untracked source/design files, and
 * installed lockfile state), excluding volatile build/evidence/ledger state.
 * Returns `''` when `projectRoot` does not own its own `.git` directory.
 */
export function computeTreeFingerprint(projectRoot, env = process.env) {
  if (!projectRoot || !commandExists('git', env)) return '';
  const { gitOwned } = resolveGitOwnership(projectRoot, env);
  if (!gitOwned) return '';

  const gitBuf = (args) => {
    const res = spawnSync('git', args, {
      cwd: projectRoot,
      env,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { status: res.status ?? 1, stdout: res.stdout || Buffer.alloc(0) };
  };

  const hash = crypto.createHash('sha256');
  hash.update('viteplus-stitch-tree-v1\0');

  const headRes = gitBuf(['rev-parse', 'HEAD']);
  const hasHead = headRes.status === 0;
  const headSha = hasHead ? headRes.stdout.toString('utf8').trim() : 'unborn-head';
  hash.update(`HEAD:${headSha}\0`);

  const statusRes = gitBuf([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    '.',
    ...FINGERPRINT_EXCLUDES,
  ]);
  hash.update('STATUS:\0');
  hash.update(statusRes.stdout);
  hash.update('\0');

  if (hasHead) {
    const diffRes = gitBuf(['diff', 'HEAD', '--binary', '--', '.', ...FINGERPRINT_EXCLUDES]);
    hash.update('DIFF_HEAD:\0');
    hash.update(diffRes.stdout);
    hash.update('\0');
  } else {
    const cachedDiff = gitBuf(['diff', '--cached', '--binary', '--', '.', ...FINGERPRINT_EXCLUDES]);
    const workDiff = gitBuf(['diff', '--binary', '--', '.', ...FINGERPRINT_EXCLUDES]);
    hash.update('DIFF_UNBORN:\0');
    hash.update(cachedDiff.stdout);
    hash.update('\0');
    hash.update(workDiff.stdout);
    hash.update('\0');
  }

  const untrackedRes = gitBuf([
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
    '--',
    '.',
    ...FINGERPRINT_EXCLUDES,
  ]);
  const untrackedPaths = untrackedRes.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .sort();

  hash.update('UNTRACKED:\0');
  for (const relPath of untrackedPaths) {
    const absPath = path.join(projectRoot, relPath);
    try {
      const st = fs.statSync(absPath);
      if (st.isFile()) {
        hash.update(`FILE:${relPath}:${st.size}\0`);
        hash.update(fs.readFileSync(absPath));
        hash.update('\0');
      }
    } catch {
      // ignore transient entry
    }
  }

  // Track installed node_modules state marker so `npm install` / `pnpm install`
  // invalidates any stale fingerprint even when package-lock.json was already committed.
  for (const marker of [
    'node_modules/.package-lock.json',
    'node_modules/.modules.yaml',
    'node_modules/.yarn-state.yml',
  ]) {
    const absMarker = path.join(projectRoot, marker);
    try {
      if (fs.existsSync(absMarker) && fs.statSync(absMarker).isFile()) {
        hash.update(`NM_MARKER:${marker}\0`);
        hash.update(fs.readFileSync(absMarker));
        hash.update('\0');
      }
    } catch {
      // ignore unreadable marker
    }
  }

  return hash.digest('hex');
}

function hashParams(params = {}) {
  const sortedKeys = Object.keys(params).sort();
  const normalized = {};
  for (const k of sortedKeys) {
    normalized[k] = params[k];
  }
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function gateCacheFilePath(projectRoot, gate) {
  const safeGate = String(gate).replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.join(projectRoot, '.specify', '.gate-cache', `${safeGate}.json`);
}

/**
 * Returns the trusted cached `passed` payload when BOTH:
 *   1. `.specify/.gate-cache/<gate>.json` matches `treeFingerprint` and `params`, AND
 *   2. `evidencePath` exists on disk with `status === "passed"` and matching `tree_fingerprint`
 *      (preventing hand-edited `evidence/*.json` from forging a cache hit).
 */
export function readGateCache({
  projectRoot,
  gate,
  treeFingerprint,
  params = {},
  evidencePath = '',
  noCache = false,
  env = process.env,
} = {}) {
  if (noCache || isNoCacheRequested([], env) || !projectRoot || !gate || !treeFingerprint) {
    return null;
  }
  if (!evidencePath || !fs.existsSync(evidencePath)) {
    return null;
  }

  try {
    const onDiskEvidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    if (
      !onDiskEvidence ||
      onDiskEvidence.status !== 'passed' ||
      onDiskEvidence.tree_fingerprint !== treeFingerprint
    ) {
      return null;
    }

    const cachePath = gateCacheFilePath(projectRoot, gate);
    if (!fs.existsSync(cachePath)) return null;
    const cacheRecord = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const expectedParamsHash = hashParams(params);

    if (
      !cacheRecord ||
      cacheRecord.gate !== gate ||
      cacheRecord.tree_fingerprint !== treeFingerprint ||
      cacheRecord.params_hash !== expectedParamsHash ||
      !cacheRecord.payload ||
      cacheRecord.payload.status !== 'passed'
    ) {
      return null;
    }

    return cacheRecord.payload;
  } catch {
    return null;
  }
}

/** Persists a verified `passed` gate result into `.specify/.gate-cache/<gate>.json` (git-ignored). */
export function writeGateCache({
  projectRoot,
  gate,
  treeFingerprint,
  params = {},
  payload,
} = {}) {
  if (!projectRoot || !gate || !treeFingerprint || !payload || payload.status !== 'passed') {
    return;
  }
  try {
    const cachePath = gateCacheFilePath(projectRoot, gate);
    const cacheDir = path.dirname(cachePath);
    fs.mkdirSync(cacheDir, { recursive: true });
    const ignorePath = path.join(cacheDir, '.gitignore');
    if (!fs.existsSync(ignorePath)) {
      fs.writeFileSync(ignorePath, '*\n', 'utf8');
    }
    const cleanPayload = { ...payload };
    delete cleanPayload.timestamp;
    delete cleanPayload.previous_status;
    delete cleanPayload.cached;

    const record = {
      gate,
      tree_fingerprint: treeFingerprint,
      params_hash: hashParams(params),
      saved_at: new Date().toISOString(),
      payload: cleanPayload,
    };
    fs.writeFileSync(cachePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  } catch {
    // best-effort cache persistence
  }
}

/** Removes any cached `passed` entry for `gate` (called whenever a gate run fails). */
export function clearGateCache(projectRoot, gate) {
  if (!projectRoot || !gate) return;
  try {
    const cachePath = gateCacheFilePath(projectRoot, gate);
    if (fs.existsSync(cachePath)) {
      fs.rmSync(cachePath, { force: true });
    }
  } catch {
    // ignore cleanup error
  }
}
