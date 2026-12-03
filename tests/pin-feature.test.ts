import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';
import { inspectActiveFeatureResolution } from '../scripts/gate-shared.mjs';

const scriptsDir = path.resolve(__dirname, '../scripts');
const pinScript = path.join(scriptsDir, 'pin-feature.sh');
const tasksGate = path.join(scriptsDir, 'check-tasks-complete.sh');
const qualityGate = path.join(scriptsDir, 'check-quality-gate.sh');

describe('pin-feature and deterministic multi-feature resolution', () => {
  let tempDir: string;

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], {
      cwd: tempDir,
      encoding: 'utf8',
    });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-feature-'));
    fs.mkdirSync(path.join(tempDir, '.specify'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'package.json'), '{"name":"multi-feat"}\n', 'utf8');
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'init');
  });

  afterEach(() => {
    removeDir(tempDir);
  });

  it('is executable, documents its verbs, and rejects unknown options with exit 2', () => {
    const stats = fs.statSync(pinScript);
    const executable = process.platform === 'win32' || (stats.mode & 0o111) > 0;
    expect(executable).toBe(true);

    const help = String(runBash(pinScript, ['--help']));
    expect(help).toContain('Usage: pin-feature.sh');
    expect(help).toContain('--snapshot-before-specify');
    expect(help).toContain('--pin');
    expect(help).toContain('--set=<path>');

    let code = 0;
    try {
      runBash(pinScript, ['--bogus'], { stdio: 'pipe' });
    } catch (err: any) {
      code = err.status;
    }
    expect(code).toBe(2);
  });

  it('pins the newly created specs/* directory even when an older higher-numbered folder exists', () => {
    // Old sort -r | head -n 1 bug: 010-legacy-spike sorted ahead of 002-checkout!
    fs.mkdirSync(path.join(tempDir, 'specs/001-auth'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'specs/010-legacy-spike'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'specs/010-legacy-spike/tasks.md'),
      '- [ ] T999 Unfinished spike\n',
      'utf8'
    );

    // 1. Snapshot before speckit.specify runs (also clears any stale prior pin)
    runBash(pinScript, ['--set=specs/001-auth'], { cwd: tempDir });
    runBash(pinScript, ['--snapshot-before-specify', '--skip-specify=False'], { cwd: tempDir });

    // 2. Simulate speckit.specify creating specs/002-checkout
    fs.mkdirSync(path.join(tempDir, 'specs/002-checkout'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'specs/002-checkout/tasks.md'),
      '- [x] T001 Complete checkout\n',
      'utf8'
    );

    // 3. Pin after specify -> binds strictly to specs/002-checkout
    const pinnedOut = String(runBash(pinScript, ['--pin'], { cwd: tempDir }));
    expect(pinnedOut).toBe('specs/002-checkout');

    // 4. Downstream gate automatically audits specs/002-checkout (passes!) instead of 010-legacy-spike
    const gateOut = String(runBash(tasksGate, [], { cwd: tempDir }));
    expect(gateOut).toContain('specs/002-checkout/tasks.md');
    expect(gateOut).toContain('TASKS GATE PASSED');
  });

  it('disambiguates parallel feature branches and .specify/feature.json without manual flags', () => {
    fs.mkdirSync(path.join(tempDir, 'specs/001-auth'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'specs/002-billing'), { recursive: true });

    // 1. Parallel git branch `feat/001-auth` -> resolves specs/001-auth
    git('checkout', '-qb', 'feat/001-auth');
    const cleanEnv = { PATH: process.env.PATH };
    const branchRes = inspectActiveFeatureResolution(tempDir, '', cleanEnv);
    expect(branchRes.ambiguous).toBe(false);
    expect(branchRes.source).toBe('git_branch');
    expect(branchRes.featureDir).toBe('specs/001-auth');

    // 2. Switch back to neutral branch (`trunk`) with `.specify/feature.json`
    git('checkout', '-qb', 'trunk');
    fs.writeFileSync(
      path.join(tempDir, '.specify/feature.json'),
      JSON.stringify({ feature_dir: 'specs/002-billing' }),
      'utf8'
    );
    const fjRes = inspectActiveFeatureResolution(tempDir, '', cleanEnv);
    expect(fjRes.ambiguous).toBe(false);
    expect(fjRes.source).toBe('feature_json');
    expect(fjRes.featureDir).toBe('specs/002-billing');
  });

  it('fails explicitly with exit 2 on true multi-feature ambiguity until disambiguated', () => {
    git('checkout', '-qb', 'trunk');
    fs.mkdirSync(path.join(tempDir, 'specs/001-auth'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'specs/002-billing'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'specs/001-auth/tasks.md'), '- [x] T001 Done\n', 'utf8');
    fs.writeFileSync(
      path.join(tempDir, 'specs/002-billing/tasks.md'),
      '- [ ] T001 Pending\n',
      'utf8'
    );

    // 1. pin-feature --pin fails with exit 2 and lists both candidates
    let pinStatus = 0;
    let pinErr = '';
    try {
      runBash(pinScript, ['--pin'], { cwd: tempDir, stdio: 'pipe' });
    } catch (err: any) {
      pinStatus = err.status;
      pinErr = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    }
    expect(pinStatus).toBe(2);
    expect(pinErr).toContain('AMBIGUOUS FEATURE DIRECTORY');
    expect(pinErr).toContain('specs/001-auth');
    expect(pinErr).toContain('specs/002-billing');

    // 2. Gates also refuse to guess (exit 2), while --help still exits 0
    let tasksStatus = 0;
    try {
      runBash(tasksGate, [], { cwd: tempDir, stdio: 'pipe' });
    } catch (err: any) {
      tasksStatus = err.status;
    }
    expect(tasksStatus).toBe(2);
    expect(String(runBash(qualityGate, ['--help'], { cwd: tempDir }))).toContain(
      'Usage: check-quality-gate.sh'
    );

    // 3. Pinning with --set=specs/001-auth resolves ambiguity across all subsequent gates
    runBash(pinScript, ['--set=specs/001-auth'], { cwd: tempDir });
    const tasksOut = String(runBash(tasksGate, [], { cwd: tempDir }));
    expect(tasksOut).toContain('specs/001-auth/tasks.md');
    expect(tasksOut).toContain('TASKS GATE PASSED');

    // 4. --clear removes the pin
    runBash(pinScript, ['--clear'], { cwd: tempDir });
    expect(inspectActiveFeatureResolution(tempDir, '', {}).ambiguous).toBe(true);
  });
});
