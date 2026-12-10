import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';

describe('check-blast-radius.sh', () => {
  const scriptPath = path.resolve(__dirname, '../scripts/check-blast-radius.sh');
  let tempStateDir: string;

  beforeEach(() => {
    tempStateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breaker-test-'));
  });

  afterEach(() => {
    removeDir(tempStateDir);
  });

  it('script should exist and be executable', () => {
    expect(fs.existsSync(scriptPath)).toBe(true);
    const stats = fs.statSync(scriptPath);
    const executable = process.platform === 'win32' || (stats.mode & 0o111) > 0;
    expect(executable).toBe(true);
  });

  it('should support --help flag and display usage instructions', () => {
    const output = runBash(scriptPath, ['--help']);
    expect(output).toContain('Usage: check-blast-radius.sh');
    expect(output).toContain('--scope=<path>');
    expect(output).toContain('--check-breaker');
    expect(output).toContain('--record-failure');
    expect(output).toContain('--reset');
  });

  it('should support --dry-run mode without modifying circuit breaker state', () => {
    const output = runBash(scriptPath, ['--dry-run', `--state-dir=${tempStateDir}`, '--record-failure']);
    expect(output).toContain('[CIRCUIT BREAKER WARNING]');
    const stateFile = path.join(tempStateDir, '.circuit-breaker-state');
    expect(fs.existsSync(stateFile)).toBe(false);
  });

  it('should record consecutive failures and trip when reaching max failures threshold', () => {
    // Attempt 1
    const out1 = runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--max-failures=3', '--record-failure']);
    expect(out1).toContain('attempt 1 of 3');

    // Attempt 2
    const out2 = runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--max-failures=3', '--record-failure']);
    expect(out2).toContain('attempt 2 of 3');

    // Healthy check before 3rd failure
    const checkOut = runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--max-failures=3', '--check-breaker']);
    expect(checkOut).toContain('Circuit breaker is healthy (failures: 2 / 3)');

    // Attempt 3: Trips the breaker
    try {
      runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--max-failures=3', '--record-failure'], { stdio: 'pipe' });
      expect.fail('Should have tripped the circuit breaker on 3rd attempt');
    } catch (error: any) {
      expect(error.status).toBe(1);
      expect(`${error.stdout ?? ''}${error.stderr ?? ''}`).toContain('CIRCUIT BREAKER TRIPPED');
    }

    // Subsequent check-breaker call must fail
    try {
      runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--max-failures=3', '--check-breaker'], { stdio: 'pipe' });
      expect.fail('check-breaker should fail when tripped');
    } catch (error: any) {
      expect(error.status).toBe(1);
      expect(`${error.stdout ?? ''}${error.stderr ?? ''}`).toContain('CIRCUIT BREAKER TRIPPED');
    }

    // Resetting breaker restores health
    const resetOut = runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--reset']);
    expect(resetOut).toContain('Circuit breaker counter reset to 0');

    const healthyAgain = runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--max-failures=3', '--check-breaker']);
    expect(healthyAgain).toContain('Circuit breaker is healthy (failures: 0 / 3)');
    // This case spawns 7 sequential bash+node processes; the default 15s budget
    // is too tight when the rest of the suite runs in parallel.
  }, 60000);

  it('records who asked for the reset, and defaults to unspecified', () => {
    // A workflow reset, a human reset and an agent reset are the same shell
    // command in the same work tree. Without this field a run cannot be audited
    // afterwards -- which is exactly why a 31-reset run could not be explained.
    const readEvents = (): any[] => {
      // emit-telemetry resolves its destination from the cwd, not from --state-dir.
      const file = path.join(tempStateDir, 'proj', '.specify', 'telemetry.jsonl');
      if (!fs.existsSync(file)) return [];
      return fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    };

    fs.mkdirSync(tempStateDir, { recursive: true });
    fs.mkdirSync(path.join(tempStateDir, 'proj', '.specify'), { recursive: true });

    runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--reset', '--source=human'], {
      cwd: path.join(tempStateDir, 'proj'),
    });
    const human = readEvents().filter((entry) => entry.event === 'circuit_breaker');
    expect(human.at(-1).details.source).toBe('human');

    runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--reset'], {
      cwd: path.join(tempStateDir, 'proj'),
    });
    const bare = readEvents().filter((entry) => entry.event === 'circuit_breaker');
    expect(bare.at(-1).details.source).toBe('unspecified');
  }, 60000);

  it('sanitizes a hostile --source so the telemetry payload stays parseable', () => {
    fs.mkdirSync(path.join(tempStateDir, 'proj2', '.specify'), { recursive: true });
    runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--reset', '--source=a"b,c'], {
      cwd: path.join(tempStateDir, 'proj2'),
    });
    const file = path.join(tempStateDir, 'proj2', '.specify', 'telemetry.jsonl');
    const events = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(events.at(-1).details.source).toBe('abc');
  }, 60000);

  it('should reset failure counter on --record-success', () => {
    runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--record-failure']);
    const stateFile = path.join(tempStateDir, '.circuit-breaker-state');
    expect(fs.readFileSync(stateFile, 'utf8')).toBe('1');

    runBash(scriptPath, [`--state-dir=${tempStateDir}`, '--record-success']);
    expect(fs.readFileSync(stateFile, 'utf8')).toBe('0');
  });

  it('check-quality-gate should integrate check-blast-radius', () => {
    const qgModulePath = path.resolve(__dirname, '../scripts/check-quality-gate.mjs');
    const content = fs.readFileSync(qgModulePath, 'utf8');
    expect(content).toContain('check-blast-radius.mjs');
    expect(content).toContain('--check-breaker');
    expect(content).toContain('--check-scope');
    expect(content).toContain('--record-failure');
    expect(content).toContain('--record-success');
    expect(content).toContain('--reset-breaker');
  });

  it('treats the gate config and the vendored audit spec as protected', () => {
    // Both were editable in the run that motivated this test. `vite.config.ts` is
    // where the gate is configured, so an addition there (an `ignorePatterns`, a
    // rule retuned to `off`) turns the gate off without deleting a line. The
    // audit spec is the audit: an agent that may edit it can pass accessibility
    // by weakening the assertions.
    for (const file of [
      'vite.config.ts',
      'tests/design/design-audit.spec.ts',
      // The visual gate's own config: viewport, tolerance, snapshot policy. A real
      // run extended it to register a second project, and nothing audited that.
      'playwright.design.config.ts',
    ]) {
      const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-protected-'));
      try {
        execFileSync('git', ['init'], { cwd: gitDir });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });
        const target = path.join(gitDir, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, '// original\n', 'utf8');
        execFileSync('git', ['add', '.'], { cwd: gitDir });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir });

        fs.writeFileSync(target, '// tampered\n', 'utf8');

        try {
          runBash(scriptPath, ['--check-scope', `--state-dir=${tempStateDir}`], {
            cwd: gitDir,
            stdio: 'pipe',
          });
          expect.fail(`${file} must be protected`);
        } catch (error: any) {
          expect(error.status).toBe(1);
          const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
          expect(combined).toContain('BLAST RADIUS VIOLATION');
          expect(combined).toContain(file.split('/')[0]);
        }
      } finally {
        removeDir(gitDir);
      }
    }
  });

  it('should detect violations when protected .specify/memory/ is modified', () => {
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-protect-test-'));
    try {
      execFileSync('git', ['init'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });
      const memDir = path.join(gitDir, '.specify/memory');
      fs.mkdirSync(memDir, { recursive: true });
      fs.writeFileSync(path.join(memDir, 'constitution.md'), 'initial', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: gitDir });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir });

      // Tamper with constitution.md
      fs.writeFileSync(path.join(memDir, 'constitution.md'), 'tampered', 'utf8');

      try {
        runBash(scriptPath, ['--check-scope'], { cwd: gitDir, stdio: 'pipe' });
        expect.fail('should fail on protected memory file tampering');
      } catch (error: any) {
        expect(error.status).toBe(1);
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).toContain('BLAST RADIUS VIOLATION');
        expect(combined).toContain('.specify/memory/');
      }
    } finally {
      removeDir(gitDir);
    }
  });

  it('enforces hybrid --scope boundaries on root app/ routes while allowing shared app/layout.tsx', () => {
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-root-app-scope-'));
    try {
      execFileSync('git', ['init'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });

      fs.mkdirSync(path.join(gitDir, 'src/features/pricing'), { recursive: true });
      fs.mkdirSync(path.join(gitDir, 'app/pricing'), { recursive: true });
      fs.mkdirSync(path.join(gitDir, 'app/about'), { recursive: true });

      fs.writeFileSync(path.join(gitDir, 'app/layout.tsx'), 'export default function Layout() { return null; }\n');
      fs.writeFileSync(path.join(gitDir, 'app/pricing/page.tsx'), 'export default function Pricing() { return null; }\n');
      fs.writeFileSync(path.join(gitDir, 'app/about/page.tsx'), 'export default function About() { return null; }\n');

      execFileSync('git', ['add', '.'], { cwd: gitDir });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir });

      // Modifying in-scope app/pricing/page.tsx + shared app/layout.tsx must PASS
      fs.writeFileSync(path.join(gitDir, 'app/pricing/page.tsx'), 'export default function Pricing() { return <main />; }\n');
      fs.writeFileSync(path.join(gitDir, 'app/layout.tsx'), 'export default function Layout() { return <html />; }\n');

      const passOut = runBash(
        scriptPath,
        ['--check-scope', '--scope=src/features/pricing,app/pricing', `--state-dir=${tempStateDir}`],
        { cwd: gitDir },
      );
      expect(passOut).toContain('within legitimate boundaries');

      // Modifying out-of-scope app/about/page.tsx must FAIL with BLAST RADIUS VIOLATION
      fs.writeFileSync(path.join(gitDir, 'app/about/page.tsx'), 'export default function About() { return <section />; }\n');

      try {
        runBash(
          scriptPath,
          ['--check-scope', '--scope=src/features/pricing,app/pricing', `--state-dir=${tempStateDir}`],
          { cwd: gitDir, stdio: 'pipe' },
        );
        expect.fail('out-of-scope root app/ route edit must fail blast-radius check');
      } catch (error: any) {
        expect(error.status).toBe(1);
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).toContain('BLAST RADIUS VIOLATION');
        expect(combined).toContain('app/about/page.tsx');
      }
    } finally {
      removeDir(gitDir);
    }
  });
});
