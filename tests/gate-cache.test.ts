import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';
import { computeTreeFingerprint } from '../scripts/gate-shared.mjs';

const scriptsDir = path.resolve(__dirname, '../scripts');
const qualityGate = path.join(scriptsDir, 'check-quality-gate.sh');
const bundleGate = path.join(scriptsDir, 'check-bundle-budget.sh');
const contractsGate = path.join(scriptsDir, 'check-contracts.sh');
const markTaskDone = path.join(scriptsDir, 'mark-task-done.sh');

describe('tree-fingerprint gate cache', () => {
  let tempDir: string;
  let binDir: string;
  let callsFile: string;
  let featureDir: string;
  let evidenceDir: string;

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], {
      cwd: tempDir,
      encoding: 'utf8',
    });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-cache-'));
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-cache-bin-'));
    callsFile = path.join(binDir, 'calls.log');
    featureDir = path.join(tempDir, 'specs/001-billing');
    evidenceDir = path.join(featureDir, 'evidence');

    fs.mkdirSync(path.join(tempDir, '.specify'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, '.gitignore'),
      'node_modules/\ndist/\nspecs/*/evidence/\n',
      'utf8'
    );
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify(
        {
          name: 'cache-fixture',
          scripts: {
            test: 'vp test --run',
            build: 'vp build',
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(tempDir, 'vitest.config.ts'), 'export default {};\n', 'utf8');
    fs.writeFileSync(path.join(tempDir, 'src/main.ts'), 'export const value = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(featureDir, 'tasks.md'),
      '- [ ] T001 Implement billing\n- [ ] T002 Add edge cases\n',
      'utf8'
    );

    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'baseline');
  });

  afterEach(() => {
    removeDir(tempDir);
    removeDir(binDir);
  });

  const installFakeVp = (testsCount: number) => {
    const vpPath = path.join(binDir, 'vp');
    fs.writeFileSync(
      vpPath,
      [
        '#!/usr/bin/env bash',
        `echo "$*" >> "${callsFile}"`,
        'if [ "$1" = "run" ]; then shift; fi',
        'case "$1" in',
        '  check) exit 0 ;;',
        '  test)',
        `    if [ "${testsCount}" -eq 0 ]; then`,
        '      echo "No test files found"',
        '    else',
        '      echo " Test Files  1 passed (1)"',
        `      echo "      Tests  ${testsCount} passed (${testsCount})"`,
        '    fi',
        '    exit 0 ;;',
        '  build)',
        '    mkdir -p dist',
        '    echo "console.log(1);" > dist/index.js',
        '    exit 0 ;;',
        'esac',
        'exit 0',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.chmodSync(vpPath, 0o755);
  };

  const countVpCalls = (): number => {
    if (!fs.existsSync(callsFile)) return 0;
    return fs
      .readFileSync(callsFile, 'utf8')
      .split('\n')
      .filter(Boolean).length;
  };

  const envWithBin = () => ({
    ...process.env,
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
  });

  it('reuses a verified quality-gate pass on identical tree, survives tasks.md ticks, and honors --no-cache', () => {
    installFakeVp(9);

    // Run 1: cold run executes vp check + vp test + vp build (3 invocations)
    const out1 = String(runBash(qualityGate, [], { cwd: tempDir, env: envWithBin() }));
    expect(out1).toContain('QUALITY GATE PASSED');
    expect(out1).not.toContain('CACHE HIT');
    expect(countVpCalls()).toBe(3);

    const ev1 = JSON.parse(fs.readFileSync(path.join(evidenceDir, 'quality-gate.json'), 'utf8'));
    expect(ev1.cached).toBe(false);
    expect(ev1.tests_executed).toBe(9);
    expect(ev1.tree_fingerprint).toMatch(/^[a-f0-9]{64}$/);

    // Run 2: identical tree -> instant cache hit, zero new vp invocations, history stays 1 line
    const out2 = String(runBash(qualityGate, [], { cwd: tempDir, env: envWithBin() }));
    expect(out2).toContain('QUALITY GATE CACHE HIT');
    expect(out2).toContain('QUALITY GATE PASSED');
    expect(countVpCalls()).toBe(3);

    const ev2 = JSON.parse(fs.readFileSync(path.join(evidenceDir, 'quality-gate.json'), 'utf8'));
    expect(ev2.cached).toBe(true);
    expect(ev2.tests_executed).toBe(9);
    expect(ev2.tree_fingerprint).toBe(ev1.tree_fingerprint);

    const historyLines = fs
      .readFileSync(path.join(evidenceDir, 'quality-gate.history.jsonl'), 'utf8')
      .trim()
      .split('\n');
    expect(historyLines).toHaveLength(1);

    // Ticking tasks.md via mark-task-done.sh must NOT invalidate code/UI gate cache!
    runBash(markTaskDone, ['--id=T001'], { cwd: tempDir, env: envWithBin() });
    const outAfterTick = String(runBash(qualityGate, [], { cwd: tempDir, env: envWithBin() }));
    expect(outAfterTick).toContain('QUALITY GATE CACHE HIT');
    expect(countVpCalls()).toBe(3);

    // --no-cache forces a real re-execution even when tree is unchanged
    const outForced = String(
      runBash(qualityGate, ['--no-cache'], { cwd: tempDir, env: envWithBin() })
    );
    expect(outForced).not.toContain('CACHE HIT');
    expect(countVpCalls()).toBe(6);

    // .specify/.gate-cache/.gitignore keeps git working tree clean (only tasks.md modified)
    const dirty = git('status', '--porcelain');
    expect(dirty).not.toContain('.gate-cache');
  });

  it('invalidates cache on source edits and refreshes mtime so mark-task-done never falsely reports STALE', () => {
    installFakeVp(5);
    runBash(qualityGate, [], { cwd: tempDir, env: envWithBin() });
    expect(countVpCalls()).toBe(3);

    // Edit and revert src/main.ts with a newer mtime than Run 1's quality-gate.json
    const mainFile = path.join(tempDir, 'src/main.ts');
    const future = new Date(Date.now() + 3000);
    fs.utimesSync(mainFile, future, future);

    // Re-running quality gate hits cache (bytes identical) AND refreshes quality-gate.json mtime
    // wait 10ms and ensure mtime is fresh relative to OS clock:
    fs.utimesSync(mainFile, new Date(Date.now() - 500), new Date(Date.now() - 500));
    const cachedOut = String(runBash(qualityGate, [], { cwd: tempDir, env: envWithBin() }));
    expect(cachedOut).toContain('QUALITY GATE CACHE HIT');

    // mark-task-done.sh succeeds because cache hit refreshed quality-gate.json
    const markOut = String(runBash(markTaskDone, ['--id=T002'], { cwd: tempDir, env: envWithBin() }));
    expect(markOut).toContain('marked T002');

    // Real content change in src/main.ts -> cache MISS -> full execution
    fs.writeFileSync(mainFile, 'export const value = 2;\n', 'utf8');
    const missOut = String(runBash(qualityGate, [], { cwd: tempDir, env: envWithBin() }));
    expect(missOut).not.toContain('CACHE HIT');
    expect(countVpCalls()).toBe(6);
  });

  it('rejects a hand-edited evidence JSON trying to forge a passed cache hit after a failure', () => {
    installFakeVp(0); // 0 executed tests -> gate fails!

    let failedCode = 0;
    try {
      runBash(qualityGate, ['--skip-build'], {
        cwd: tempDir,
        env: envWithBin(),
        stdio: 'pipe',
      });
    } catch (err: any) {
      failedCode = err.status;
    }
    expect(failedCode).toBe(1);

    // Hand-edit quality-gate.json to claim status: "passed" with the real tree_fingerprint
    const qgJsonPath = path.join(evidenceDir, 'quality-gate.json');
    const forged = JSON.parse(fs.readFileSync(qgJsonPath, 'utf8'));
    expect(forged.tree_fingerprint).toBe(computeTreeFingerprint(tempDir, envWithBin()));
    forged.status = 'passed';
    forged.tests_executed = 10;
    fs.writeFileSync(qgJsonPath, `${JSON.stringify(forged, null, 2)}\n`, 'utf8');

    // Re-running MUST miss trusted .gate-cache, execute vp for real, and fail again!
    let secondCode = 0;
    try {
      runBash(qualityGate, ['--skip-build'], {
        cwd: tempDir,
        env: envWithBin(),
        stdio: 'pipe',
      });
    } catch (err: any) {
      secondCode = err.status;
    }
    expect(secondCode).toBe(1);
    expect(JSON.parse(fs.readFileSync(qgJsonPath, 'utf8')).status).toBe('failed');
  });

  it('caches check-bundle-budget and check-contracts and invalidates when designs or budgets change', () => {
    installFakeVp(4);

    // 1. Bundle budget cache hit & parameter invalidation
    runBash(bundleGate, [], { cwd: tempDir, env: envWithBin() });
    expect(countVpCalls()).toBe(1); // 1 build

    const bundleHit = String(runBash(bundleGate, [], { cwd: tempDir, env: envWithBin() }));
    expect(bundleHit).toContain('PERFORMANCE GATE CACHE HIT');
    expect(countVpCalls()).toBe(1); // 0 extra builds!

    // Changing --max-chunk-kb invalidates params hash -> runs build
    runBash(bundleGate, ['--max-chunk-kb=300'], { cwd: tempDir, env: envWithBin() });
    expect(countVpCalls()).toBe(2);

    // 2. Contracts gate cache hit & design file invalidation
    const designsDir = path.join(featureDir, 'designs');
    fs.mkdirSync(designsDir, { recursive: true });
    fs.writeFileSync(
      path.join(designsDir, 'routes-manifest.json'),
      JSON.stringify({ screens: [{ id: 'home', route: '/', selector: '[data-testid="home"]' }] }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tempDir, 'src/Home.tsx'),
      'export const Home = () => <main data-testid="home">Hi</main>;\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tempDir, 'src/App.tsx'),
      'import { Home } from "./Home";\nexport const App = () => <Home />;\n',
      'utf8'
    );

    const c1 = String(runBash(contractsGate, ['--require-ui'], { cwd: tempDir, env: envWithBin() }));
    expect(c1).not.toContain('CACHE HIT');

    const c2 = String(runBash(contractsGate, ['--require-ui'], { cwd: tempDir, env: envWithBin() }));
    expect(c2).toContain('CONTRACT GATE CACHE HIT');

    // Introducing a ghost selector in routes-manifest.json invalidates fingerprint and fails!
    fs.writeFileSync(
      path.join(designsDir, 'routes-manifest.json'),
      JSON.stringify({ screens: [{ id: 'home', route: '/', selector: '[data-testid="missing"]' }] }),
      'utf8'
    );
    let contractStatus = 0;
    try {
      runBash(contractsGate, ['--require-ui'], {
        cwd: tempDir,
        env: envWithBin(),
        stdio: 'pipe',
      });
    } catch (err: any) {
      contractStatus = err.status;
    }
    expect(contractStatus).toBe(1);
  });
});
