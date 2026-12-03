#!/usr/bin/env node
// ==============================================================================
// pin-feature.mjs — Deterministic Active Feature Directory Resolver & Pinner
// ------------------------------------------------------------------------------
// Eliminates silent `sort -r | head -n 1` guessing in multi-feature or parallel-
// branch repositories by resolving and persisting `.specify/.active-feature` at
// the start of a workflow run and failing explicitly on real ambiguity.
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveProjectRoot,
  inspectActiveFeatureResolution,
  writePinnedFeatureDir,
  clearPinnedFeatureDir,
  formatAmbiguousFeatureError,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);

export const HELP_TEXT = `Usage: pin-feature.sh [options]

Deterministically resolves, pins, or prints the active feature directory under specs/.

Verbs:
  --snapshot-before-specify  Record pre-existing specs/* directories before speckit.specify
                             runs (clears stale pin when --skip-specify is false).
  --pin                      Resolve the active feature directory (preferring any newly
                             created specs/* dir since --snapshot-before-specify), persist
                             it to .specify/.active-feature, and print it on stdout.
  --set=<path>               Explicitly pin an existing feature directory (e.g. specs/001-auth).
  --print                    Print the resolved active feature directory without modifying state.
  --clear                    Remove .specify/.active-feature and pre-specify snapshot state.
  --help                     Show this help message.

Options:
  --feature-dir=<path>       Explicit feature directory override (used with --pin / --snapshot-before-specify)
  --skip-specify=<bool>      Whether speckit.specify is skipped in this run (true/false)

Exit Codes:
  0                          Resolved / pinned / cleared successfully
  1                          No feature directory exists under specs/ when --pin requires one
  2                          Invalid option, missing target directory, or ambiguous specs/*
`;

function parseBool(raw) {
  const norm = String(raw ?? '')
    .trim()
    .toLowerCase();
  return norm === 'true' || norm === '1' || norm === 'yes';
}

function listSpecsDirNames(projectRoot) {
  const specsRoot = path.join(projectRoot, 'specs');
  if (!fs.existsSync(specsRoot)) return [];
  try {
    return fs
      .readdirSync(specsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function resolveExistingSpecsDir(projectRoot, cwd, rawPath) {
  const trimmed = String(rawPath || '')
    .trim()
    .replace(/\/+$/, '');
  if (!trimmed) return '';
  for (const candidate of [trimmed, trimmed.startsWith('specs/') ? trimmed : `specs/${trimmed}`]) {
    const abs = path.isAbsolute(candidate) ? candidate : path.resolve(cwd, candidate);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      return path.relative(projectRoot, abs).replace(/\\/g, '/') || '.';
    }
    const absRoot = path.join(projectRoot, candidate);
    if (fs.existsSync(absRoot) && fs.statSync(absRoot).isDirectory()) {
      return path.relative(projectRoot, absRoot).replace(/\\/g, '/') || '.';
    }
  }
  return '';
}

export function runPinFeature(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    writeOut = (text) => process.stdout.write(text),
    errLog = (line) => console.error(line),
  } = {}
) {
  let verb = '';
  let setTarget = '';
  let featureDir = '';
  let skipSpecifyRaw = 'false';

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      writeOut(HELP_TEXT);
      return 0;
    }
    if (arg === '--snapshot-before-specify') {
      verb = 'snapshot';
    } else if (arg === '--pin') {
      verb = 'pin';
    } else if (arg === '--print') {
      verb = 'print';
    } else if (arg === '--clear') {
      verb = 'clear';
    } else if (arg.startsWith('--set=')) {
      verb = 'set';
      setTarget = arg.slice('--set='.length);
    } else if (arg.startsWith('--feature-dir=')) {
      featureDir = arg.slice('--feature-dir='.length).trim();
    } else if (arg.startsWith('--skip-specify=')) {
      skipSpecifyRaw = arg.slice('--skip-specify='.length);
    } else {
      errLog(`Unknown option: ${arg}`);
      return 2;
    }
  }

  if (!verb) {
    writeOut(HELP_TEXT);
    return 2;
  }

  const projectRoot = resolveProjectRoot(cwd);
  const specifyDir = path.join(projectRoot, '.specify');
  const snapshotPath = path.join(specifyDir, '.pre-specify-specs.json');

  if (verb === 'clear') {
    clearPinnedFeatureDir(cwd, { clearSnapshot: true });
    writeOut('✓ Cleared pinned feature state.\n');
    return 0;
  }

  if (verb === 'set') {
    const validRel = resolveExistingSpecsDir(projectRoot, cwd, setTarget);
    if (!validRel) {
      errLog(`❌ [PIN FEATURE]: Feature directory does not exist: '${setTarget || 'empty'}'.`);
      return 2;
    }
    const pinned = writePinnedFeatureDir(projectRoot, validRel, 'manual_set');
    fs.rmSync(snapshotPath, { force: true });
    writeOut(`✓ Pinned active feature: ${pinned}\n`);
    return 0;
  }

  if (verb === 'snapshot') {
    fs.mkdirSync(specifyDir, { recursive: true });
    const skipSpecify = parseBool(skipSpecifyRaw);
    if (!skipSpecify && !featureDir && !env.SPECIFY_FEATURE_DIR) {
      // Starting a fresh `speckit.specify` run: drop any stale pin from an earlier
      // feature so `--pin` will bind to the newly created directory.
      clearPinnedFeatureDir(projectRoot, { clearSnapshot: false });
    }
    const existing = listSpecsDirNames(projectRoot);
    fs.writeFileSync(
      snapshotPath,
      `${JSON.stringify({ timestamp: new Date().toISOString(), dirs: existing }, null, 2)}\n`,
      'utf8'
    );
    return 0;
  }

  if (verb === 'print') {
    const res = inspectActiveFeatureResolution(cwd, featureDir, env);
    if (res.ambiguous) {
      errLog(formatAmbiguousFeatureError(res.candidates));
      return 2;
    }
    if (res.featureDir) {
      writeOut(res.featureDir);
    }
    return 0;
  }

  // verb === 'pin'
  const explicit = featureDir || env.SPECIFY_FEATURE_DIR || env.FEATURE_DIR || '';
  if (explicit) {
    const validExplicit = resolveExistingSpecsDir(projectRoot, cwd, explicit);
    if (!validExplicit) {
      errLog(`❌ [PIN FEATURE]: Explicit feature directory does not exist: '${explicit}'.`);
      return 2;
    }
    const pinned = writePinnedFeatureDir(projectRoot, validExplicit, 'explicit');
    fs.rmSync(snapshotPath, { force: true });
    const relOut = path.relative(cwd, path.join(projectRoot, pinned)).replace(/\\/g, '/');
    writeOut(relOut || pinned);
    return 0;
  }

  // Check if `speckit.specify` created a brand-new directory under `specs/`
  if (fs.existsSync(snapshotPath)) {
    try {
      const snap = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      const beforeSet = new Set(Array.isArray(snap?.dirs) ? snap.dirs : []);
      const currentDirs = listSpecsDirNames(projectRoot);
      const added = currentDirs.filter((name) => !beforeSet.has(name));
      fs.rmSync(snapshotPath, { force: true });

      if (added.length === 1) {
        const createdRel = `specs/${added[0]}`;
        const pinned = writePinnedFeatureDir(projectRoot, createdRel, 'created_by_specify');
        const relOut = path.relative(cwd, path.join(projectRoot, pinned)).replace(/\\/g, '/');
        writeOut(relOut || pinned);
        return 0;
      }
    } catch {
      fs.rmSync(snapshotPath, { force: true });
    }
  }

  const res = inspectActiveFeatureResolution(cwd, '', env);
  if (res.ambiguous) {
    errLog(formatAmbiguousFeatureError(res.candidates));
    return 2;
  }

  if (!res.featureDir) {
    errLog(
      '❌ [PIN FEATURE]: No feature directory found under specs/. Run without skip_specify or create specs/<feature>/spec.md first.'
    );
    return 1;
  }

  const absResolved = path.isAbsolute(res.featureDir)
    ? res.featureDir
    : path.resolve(cwd, res.featureDir);
  const relToRoot = path.relative(projectRoot, absResolved).replace(/\\/g, '/');
  writePinnedFeatureDir(projectRoot, relToRoot, res.source);
  writeOut(res.featureDir);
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
  process.exit(runPinFeature(process.argv.slice(2)));
}
