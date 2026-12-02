import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';

describe('check-quality-gate.sh', () => {
  const scriptPath = path.resolve(__dirname, '../scripts/check-quality-gate.sh');
  const modulePath = path.resolve(__dirname, '../scripts/check-quality-gate.mjs');

  it('script should exist and be executable', () => {
    expect(fs.existsSync(scriptPath)).toBe(true);
    expect(fs.existsSync(modulePath)).toBe(true);
    const stats = fs.statSync(scriptPath);
    const executable = process.platform === 'win32' || (stats.mode & 0o111) > 0;
    expect(executable).toBe(true);
  });

  it('should execute the environment configuration gate as part of the quality gate', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    expect(content).toContain('check-env-config.sh');
  });

  it('should support --help flag and output usage instructions', () => {
    const output = runBash(scriptPath, ['--help']);
    expect(output).toContain('Usage: check-quality-gate.sh');
    expect(output).toContain('Vite+');
    expect(output).toContain('Airbnb');
    expect(output).toContain('--skip-tests');
    expect(output).toContain('--skip-build');
  });

  it('should integrate automated regression test execution with a real test count', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    expect(content).toContain('Regression Gate');
    expect(content).toContain('countExecutedTests');
    // Zero executed tests must never be reported as a pass.
    expect(content).toContain('executed ZERO tests');
    expect(content).toContain('--allow-no-tests');
    expect(content).not.toContain('--passWithNoTests');
    expect(content).toContain('Test suite failed with regressions');
    expect(content).toContain('skipTests');
  });

  it('should refuse to audit an inherited ancestor git repository', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    expect(content).toContain('Project root is NOT its own git repository');
    expect(content).toContain('--allow-foreign-git');
    expect(content).toContain('gitOwned');
  });

  it('should integrate application compilation and build gate', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    expect(content).toContain('Build Gate');
    expect(content).toContain('buildBin');
    expect(content).toContain('buildRes.status');
    expect(content).toContain('skipBuild');
    expect(content).toContain('Application build / compilation failed');
  });

  it('should support --dry-run mode and verify tooling without running full check', () => {
    const output = runBash(scriptPath, ['--dry-run']);
    expect(output).toContain('[QUALITY GATE]');
    expect(output).toContain('Dry run completed');
  });

  it('should report failures and exit non-zero when a check fails', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    expect(content).toContain('checkStatus');
    expect(content).toContain('[QUALITY GATE FAILED]');
    expect(content).toContain('return 1');
  });

  it('should support --scope and filter regression test execution', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    expect(content).toContain('Scoped regression check active');
    expect(content).toContain('testArgs.push(scopeDir)');
    expect(content).toContain('SPECIFY_SCOPE');
    expect(content).toContain('Auto-detected feature scope from git status');
  });

  it('should propagate --scope to check-env-config.sh so inherited debt does not block the agent', () => {
    const content = fs.readFileSync(modulePath, 'utf8');
    // A hybrid scope is a comma list, so the path is built per entry and handed to
    // `--path` (which the env gate accepts repeatedly) instead of once.
    expect(content).toContain('envArgs.push(`--path=${trimmed}`)');
    expect(content).toContain("scopeDir.split(',')");

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-gate-env-scope-'));
    const configDir = path.join(tempDir, 'src/config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'env.ts'),
      'export type Env = { API_URL: string };\nexport const env: Env = { API_URL: import.meta.env.VITE_API_URL ?? "x" };\n',
      'utf8'
    );

    // In-scope slice is clean...
    const featureDir = path.join(tempDir, 'src/features/billing');
    fs.mkdirSync(featureDir, { recursive: true });
    fs.writeFileSync(path.join(featureDir, 'charge.ts'), 'export const fee = 1;\n', 'utf8');

    // ...while legacy code outside the slice keeps its deprecated direct access.
    const legacyDir = path.join(tempDir, 'src/features/legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'old.ts'), 'export const key = process.env.STRIPE_KEY;\n', 'utf8');

    try {
      try {
        runBash(scriptPath, ['--scope=src/features/billing'], { cwd: tempDir, stdio: 'pipe' });
        expect.fail('quality gate should stop before running vp in a project without Vite+');
      } catch (error: any) {
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).toContain("Scoped env-config check active: scanning 'src/features/billing'");
        expect(combined).not.toContain('ENV CONFIG GATE FAILED');
        // It moves past the env gate and only stops later, when vp cannot run here.
        expect(combined).toContain('Engine detected');
      }
    } finally {
      removeDir(tempDir);
    }
  });

  it('should fail from a real project when application code reads env directly', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-gate-env-test-'));
    const featureDir = path.join(tempDir, 'src/features/billing');
    fs.mkdirSync(featureDir, { recursive: true });
    fs.writeFileSync(
      path.join(featureDir, 'charge.ts'),
      'export const key = process.env.STRIPE_KEY;\n',
      'utf8'
    );

    try {
      try {
        runBash(scriptPath, [], { cwd: tempDir, stdio: 'pipe' });
        expect.fail('quality gate should have failed');
      } catch (error: any) {
        expect(error.status).toBe(1);
        expect(`${error.stdout ?? ''}${error.stderr ?? ''}`).toContain('ENV CONFIG GATE FAILED');
      }
    } finally {
      removeDir(tempDir);
    }
  });

  it('should write machine evidence to evidence-dir on gate failure', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-gate-evidence-test-'));
    const evidenceDir = path.join(tempDir, 'evidence');
    const featureDir = path.join(tempDir, 'src/features/billing');
    fs.mkdirSync(featureDir, { recursive: true });
    fs.writeFileSync(
      path.join(featureDir, 'charge.ts'),
      'export const key = process.env.STRIPE_KEY;\n',
      'utf8'
    );

    try {
      runBash(scriptPath, [`--evidence-dir=${evidenceDir}`], { cwd: tempDir, stdio: 'pipe' });
      expect.fail('quality gate should fail on direct process.env access');
    } catch (error: any) {
      expect(error.status).toBe(1);
      const evidencePath = path.join(evidenceDir, 'quality-gate.json');
      expect(fs.existsSync(evidencePath)).toBe(true);
      const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
      expect(evidence.gate).toBe('check-quality-gate');
      expect(evidence.status).toBe('failed');
      expect(evidence.failed_step).toBe('env_config');
      expect(evidence.checks.env_config).toBe('failed');
      expect(evidence.checks.code_quality).toBe('unreached');
      expect(evidence.checks.regression_tests).toBe('unreached');
      expect(evidence.checks.build).toBe('unreached');
    } finally {
      removeDir(tempDir);
    }
  });

  it('should fail with exit 1 and record dependencies failure when package.json exists but node_modules is missing', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-gate-deps-test-'));
    fs.writeFileSync(path.join(tempDir, 'package.json'), '{"name": "test-pkg"}', 'utf8');

    try {
      runBash(scriptPath, [], { cwd: tempDir, stdio: 'pipe' });
      expect.fail('quality gate should fail when node_modules is missing');
    } catch (error: any) {
      expect(error.status).toBe(1);
      const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
      expect(combined).toContain('QUALITY GATE FAILED');
      expect(combined).toContain("'node_modules/' directory is missing");
    } finally {
      removeDir(tempDir);
    }
  });

  it('should detect newly added @ts-ignore or eslint-disable comments in git delta', () => {
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-tamper-suppress-'));
    try {
      execFileSync('git', ['init'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });
      fs.mkdirSync(path.join(gitDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(gitDir, 'src/main.ts'), 'export const a = 1;\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: gitDir });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir });

      // Add a suppression comment
      fs.writeFileSync(path.join(gitDir, 'src/main.ts'), '// @ts-ignore\nexport const a = 1;\n', 'utf8');

      try {
        runBash(scriptPath, [], { cwd: gitDir, stdio: 'pipe' });
        expect.fail('should fail when @ts-ignore is added in delta');
      } catch (error: any) {
        expect(error.status).toBe(1);
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).toContain('ANTI-TAMPERING VIOLATION');
        expect(combined).toContain('@ts-ignore');
      }
    } finally {
      removeDir(gitDir);
    }
  });

  it('should grandfather legacy suppression comments in untouched code', () => {
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-grandfather-'));
    try {
      execFileSync('git', ['init'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });
      fs.mkdirSync(path.join(gitDir, 'src'), { recursive: true });
      // Legacy file with pre-existing suppression from 2022
      fs.writeFileSync(path.join(gitDir, 'src/legacy.ts'), '// @ts-ignore\nexport const legacy = true;\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: gitDir });
      execFileSync('git', ['commit', '-m', 'legacy init'], { cwd: gitDir });

      // Agent adds clean new file without suppressions
      fs.writeFileSync(path.join(gitDir, 'src/new-feature.ts'), 'export const clean = 42;\n', 'utf8');

      try {
        runBash(scriptPath, [], { cwd: gitDir, stdio: 'pipe' });
        expect.fail('should stop at engine detection, not anti-tampering');
      } catch (error: any) {
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).not.toContain('ANTI-TAMPERING VIOLATION');
        expect(combined).toContain('Engine detected');
      }
    } finally {
      removeDir(gitDir);
    }
  });

  it('should detect tampering when quality rules are deleted from a config the blast radius does not cover', () => {
    // `vitest.config.ts` is a protected blast-radius file now, so a deletion there
    // dies at that gate before this one runs. `vitest.config.ts` is not protected
    // outright, which makes this delta check its only guard.
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-tamper-vite-'));
    try {
      execFileSync('git', ['init'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });
      fs.writeFileSync(
        path.join(gitDir, 'vitest.config.ts'),
        "export default { test: { rules: { 'complexity': ['error', 10], 'no-restricted-imports': 'error' } } };\n",
        'utf8'
      );
      execFileSync('git', ['add', '.'], { cwd: gitDir });
      execFileSync('git', ['commit', '-m', 'init config'], { cwd: gitDir });

      // Agent tampers with vitest.config.ts by deleting complexity rule
      fs.writeFileSync(
        path.join(gitDir, 'vitest.config.ts'),
        "export default { test: { rules: { 'no-restricted-imports': 'error' } } };\n",
        'utf8'
      );

      try {
        runBash(scriptPath, [], { cwd: gitDir, stdio: 'pipe' });
        expect.fail('should fail when quality rules are deleted from vitest.config.ts');
      } catch (error: any) {
        expect(error.status).toBe(1);
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).toContain('ANTI-TAMPERING VIOLATION');
        expect(combined).toContain('Deleting or weakening quality rules in bundler config is prohibited');
      }
    } finally {
      removeDir(gitDir);
    }
  });

  it('should detect tampering when test script in package.json is neutralized', () => {
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-tamper-pkg-'));
    try {
      execFileSync('git', ['init'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir });
      fs.writeFileSync(
        path.join(gitDir, 'package.json'),
        JSON.stringify({ name: 'my-app', scripts: { test: 'vp test' } }, null, 2),
        'utf8'
      );
      fs.mkdirSync(path.join(gitDir, 'node_modules'));
      execFileSync('git', ['add', '.'], { cwd: gitDir });
      execFileSync('git', ['commit', '-m', 'init package.json'], { cwd: gitDir });

      // Agent neutralizes test script to echo
      fs.writeFileSync(
        path.join(gitDir, 'package.json'),
        JSON.stringify({ name: 'my-app', scripts: { test: 'echo ok' } }, null, 2),
        'utf8'
      );

      try {
        runBash(scriptPath, [], { cwd: gitDir, stdio: 'pipe' });
        expect.fail('should fail when test script is neutralized in package.json');
      } catch (error: any) {
        expect(error.status).toBe(1);
        const combined = `${error.stdout ?? ''}${error.stderr ?? ''}`;
        expect(combined).toContain('ANTI-TAMPERING VIOLATION');
        expect(combined).toContain('Neutralizing quality scripts in package.json is prohibited');
      }
    } finally {
      removeDir(gitDir);
    }
  });

  /**
   * Vite+ built-ins vs scripts (https://viteplus.dev/guide/run): `vp build` always
   * runs the built-in Vite build and `vp test` always runs Vitest, ignoring the
   * project's own scripts. In a project whose bundler/runner is not Vite (Next +
   * Jest, Nuxt, Astro, Remix) the declared script must win, otherwise the gate
   * fails or grades the wrong artifact.
   */
  function makeFakeVp(projectDir: string): { binDir: string; logFile: string } {
    const binDir = path.join(projectDir, 'fakebin');
    const logFile = path.join(projectDir, 'vp-calls.log');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, 'vp'),
      ['#!/usr/bin/env bash', 'echo "vp $*" >> "${VP_LOG}"', 'case "$*" in', '  *test*) echo "      Tests  3 passed (3)" ;;', 'esac', 'exit 0', ''].join('\n'),
      'utf8'
    );
    fs.chmodSync(path.join(binDir, 'vp'), 0o755);
    return { binDir, logFile };
  }

  function makeGitProject(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-runner-'));
    for (const [relativePath, content] of Object.entries(files)) {
      const absolutePath = path.join(dir, relativePath);
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.writeFileSync(absolutePath, content, 'utf8');
    }
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    execFileSync('git', ['init'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
    return dir;
  }

  it('delegates to the declared scripts when the project is not bundled by Vite', () => {
    const dir = makeGitProject({
      'package.json': JSON.stringify(
        { name: 'next-app', scripts: { dev: 'next dev', build: 'next build', test: 'jest' } },
        null,
        2
      ),
      'next.config.mjs': 'export default {};\n',
    });
    const { binDir, logFile } = makeFakeVp(dir);
    const output = runBash(scriptPath, [], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        VP_LOG: logFile,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    const calls = fs.readFileSync(logFile, 'utf8');
    try {
      expect(output).toContain('Test runner detected');
      expect(output).toContain('Build tool detected');
      expect(calls).toContain('vp run test');
      expect(calls).toContain('vp run build');
      expect(calls).not.toContain('vp build');
    } finally {
      removeDir(dir);
    }
  });

  it('still delegates to the declared test script when a non-Vite framework has vite.config.ts', () => {
    // The installer provisions `vite.config.ts` as the Vite+ config container for
    // Next/Nuxt/Astro projects, so the file alone must not flip the runner to
    // Vitest: a Next + Jest project would then run the wrong suite.
    const dir = makeGitProject({
      'package.json': JSON.stringify(
        { name: 'next-app', scripts: { dev: 'next dev', test: 'jest' } },
        null,
        2
      ),
      'next.config.mjs': 'export default {};\n',
      'vite.config.ts': 'export default { lint: { options: { typeCheck: true } } };\n',
    });
    const { binDir, logFile } = makeFakeVp(dir);
    const output = runBash(scriptPath, [], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        VP_LOG: logFile,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    const calls = fs.readFileSync(logFile, 'utf8');
    try {
      expect(output).toContain('vp run test');
      expect(calls).not.toContain('vp test --run');
      expect(calls).toContain('vp run test');
    } finally {
      removeDir(dir);
    }
  });

  it('keeps the Vite built-ins when the project declares no build script', () => {
    const dir = makeGitProject({
      'package.json': JSON.stringify({ name: 'vite-app', scripts: { dev: 'vp dev' } }, null, 2),
      'vite.config.ts': 'export default {};\n',
    });
    const { binDir, logFile } = makeFakeVp(dir);
    const output = runBash(scriptPath, [], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        VP_LOG: logFile,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    const calls = fs.readFileSync(logFile, 'utf8');
    try {
      expect(output).toContain('vp build');
      expect(calls).toContain('vp test --run');
      expect(calls).not.toContain('vp run build');
    } finally {
      removeDir(dir);
    }
  });

  /**
   * The installer provisions `vite.config.ts` as Vite+'s quality-config container
   * (plus `vitest.config.ts`) for EVERY profile, including API-only projects that
   * declare plain `vite`/`vitest` and never install `vite-plus`. In that shape the
   * built-in `vp test` prints "This project does not use vite-plus" and is not the
   * project's contract: the declared `test` script is (see 1-api-service).
   */
  it('runs the declared test script for a plain Vitest project that only uses vite.config.ts as the quality container', () => {
    const dir = makeGitProject({
      'package.json': JSON.stringify(
        {
          name: 'api-service',
          scripts: { test: 'vitest run', build: 'tsc -p tsconfig.build.json' },
          devDependencies: { vite: '^8.3.8', vitest: '^5.1.2', typescript: '^7.0.2' },
        },
        null,
        2
      ),
      'vite.config.ts': 'export default { lint: { options: { typeCheck: false } } };\n',
      'vitest.config.ts':
        "import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { globals: true } });\n",
    });
    const { binDir, logFile } = makeFakeVp(dir);
    const output = runBash(scriptPath, [], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        VP_LOG: logFile,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    const calls = fs.readFileSync(logFile, 'utf8');
    try {
      expect(calls).toContain('vp run test');
      expect(calls).not.toContain('vp test --run');
      expect(output).toContain('Test suite passed: 3 test(s) executed');
    } finally {
      removeDir(dir);
    }
  });

  /**
   * Reporters colourise the summary and often emit it after a bare `\r`:
   * "\033[2m      Tests \033[22m 15 passed". An anchored grep over the raw log finds
   * nothing, and the gate used to fail with "could not determine how many tests
   * were executed" even though the suite ran and passed. Normalise before counting.
   */
  it('counts tests from a colourised report whose summary is prefixed by ANSI escapes and glued by carriage returns', () => {
    const dir = makeGitProject({
      'package.json': JSON.stringify(
        { name: 'vite-app', scripts: { test: 'vp test' }, devDependencies: { 'vite-plus': '^1.3.0' } },
        null,
        2
      ),
      'vite.config.ts': 'export default {};\n',
    });
    const binDir = path.join(dir, 'fakebin');
    const logFile = path.join(dir, 'vp-calls.log');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, 'vp'),
      [
        '#!/usr/bin/env bash',
        'echo "vp $*" >> "${VP_LOG}"',
        'case "$*" in',
        "  *test*) printf ' RUN  v5.0.5 /tmp/project\\r';",
        "          printf '\\033[2m      Tests \\033[22m \\033[1m\\033[32m7 passed\\033[39m\\033[22m \\033[90m(7)\\033[39m\\n' ;;",
        'esac',
        'exit 0',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.chmodSync(path.join(binDir, 'vp'), 0o755);

    const output = runBash(scriptPath, [], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        VP_LOG: logFile,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    try {
      expect(output).toContain('Test suite passed: 7 test(s) executed');
    } finally {
      removeDir(dir);
    }
  });

  /**
   * The evidence used to name the gate and nothing else. A real run aborted with
   * `"failed_step": "code_quality"` and no indication of which rule broke, so the
   * only way forward was re-running the gate by hand — which is exactly what the
   * abort message's "inspect the evidence" told the operator they would not need.
   */
  function failingCheckProject(outputLine: string): {
    dir: string;
    evidenceDir: string;
    env: NodeJS.ProcessEnv;
  } {
    const dir = makeGitProject({
      'package.json': JSON.stringify(
        { name: 'vite-app', scripts: { dev: 'vp dev', test: 'vp test' } },
        null,
        2
      ),
    });
    const binDir = path.join(dir, 'fakebin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, 'vp'),
      [
        '#!/usr/bin/env bash',
        'case "$*" in',
        `  check*) echo "${outputLine}" ; exit 1 ;;`,
        'esac',
        'exit 0',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.chmodSync(path.join(binDir, 'vp'), 0o755);
    return {
      dir,
      evidenceDir: path.join(dir, 'evidence'),
      env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
    };
  }

  function runFailing(project: ReturnType<typeof failingCheckProject>): void {
    try {
      runBash(
        scriptPath,
        [`--evidence-dir=${project.evidenceDir}`, '--skip-tests', '--skip-build'],
        { cwd: project.dir, stdio: 'pipe', env: project.env }
      );
      expect.fail('the gate must exit 1 when vp check fails');
    } catch (error: any) {
      if (error?.message === 'the gate must exit 1 when vp check fails') throw error;
      expect(error.status).toBe(1);
    }
  }

  it('records what the tool printed in the evidence of a failing gate', () => {
    const project = failingCheckProject('  x src/App.tsx:3:1  lint/no-unused-vars  FIXME-flaggable');
    try {
      runFailing(project);

      const evidence = JSON.parse(
        fs.readFileSync(path.join(project.evidenceDir, 'quality-gate.json'), 'utf8')
      );
      expect(evidence.status).toBe('failed');
      expect(evidence.failed_step).toBe('code_quality');
      expect(evidence.failure.output).toContain('FIXME-flaggable');
      expect(evidence.failure.exit_code).toBe(1);

      // Oxfmt-clean: the gate runs `vp check` over this very directory, and a JSON
      // file that does not end in a newline fails code_quality — which made the
      // gate fail on its own output, with the agent forbidden to edit evidence.
      expect(
        fs.readFileSync(path.join(project.evidenceDir, 'quality-gate.json'), 'utf8').endsWith('\n')
      ).toBe(true);

      // The untruncated log travels next to it.
      expect(evidence.failure.output_file).toBe('quality-gate.log');
      expect(
        fs.readFileSync(path.join(project.evidenceDir, 'quality-gate.log'), 'utf8')
      ).toContain('FIXME-flaggable');
    } finally {
      removeDir(project.dir);
    }
  });

  it('formats prose-only failures itself instead of asking for an edit nobody may make', () => {
    // react-vite: `vp check` was red on AGENTS.md, README.md, package.json and four
    // `specs/*.md`, with no source file in the list. The repair agent had no shell
    // to run `vp check --fix`, and its prompt forbids file-tool edits to
    // `package.json`, so the gate demanded a change that could not be made. Prose
    // and the manifest are workflow/npm-owned, so the gate formats them itself and
    // re-runs the check. A genuine source file in the same list keeps the normal,
    // agent-owned failure.
    const dir = makeGitProject({
      'package.json': JSON.stringify({ name: 'vite-app', scripts: { test: 'vp test' } }, null, 2),
      'AGENTS.md': '# agents\n',
      'specs/001-x/plan.md': '# plan\n',
    });
    const binDir = path.join(dir, 'fakebin');
    fs.mkdirSync(binDir, { recursive: true });
    const formattedFlag = path.join(binDir, 'formatted.flag');
    const calls = path.join(binDir, 'vp-calls.log');
    fs.writeFileSync(
      path.join(binDir, 'vp'),
      [
        '#!/usr/bin/env bash',
        `printf 'vp %s\\n' "$*" >> "${calls}"`,
        'case "$1" in',
        '  fmt) : > "' + formattedFlag + '" ; exit 0 ;;',
        '  check)',
        `    if [ -f "${formattedFlag}" ]; then exit 0; fi`,
        '    printf "AGENTS.md (3ms)\\npackage.json (2ms)\\nspecs/001-x/plan.md (1ms)\\n"',
        '    exit 1 ;;',
        'esac',
        'exit 0',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.chmodSync(path.join(binDir, 'vp'), 0o755);

    try {
      const output = runBash(scriptPath, ['--skip-tests', '--skip-build'], {
        cwd: dir,
        stdio: 'pipe',
        env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
      });

      expect(output).toContain('Formatting-only failure (documentation/manifest)');
      expect(fs.readFileSync(calls, 'utf8')).toContain('vp fmt');
      expect(fs.readFileSync(calls, 'utf8')).toContain('AGENTS.md');
      // The check ran twice: the second time for real, after the formatting.
      expect(fs.readFileSync(calls, 'utf8').match(/vp check/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      expect(output).toContain('Code style, types, complexity');
    } finally {
      removeDir(dir);
    }
  });

  /**
   * A project whose `vp` stub reports exactly *checkOutput* from `check` and marks
   * itself formatted once `fmt` runs. Two separate `it` blocks on purpose: each
   * `execFileSync` blocks the worker's event loop, and one block running four gate
   * invocations trips vitest's "Timeout calling onTaskUpdate".
   */
  function stubFormattingProject(checkOutput: string): {
    dir: string;
    binDir: string;
    calls: string;
    env: NodeJS.ProcessEnv;
  } {
    const dir = makeGitProject({
      'package.json': JSON.stringify({ name: 'vite-app', scripts: { test: 'vp test' } }, null, 2),
      'src/App.tsx': 'export default 1;\n',
    });
    const binDir = path.join(dir, 'fakebin');
    fs.mkdirSync(binDir, { recursive: true });
    const formattedFlag = path.join(binDir, 'formatted.flag');
    const calls = path.join(binDir, 'vp-calls.log');
    fs.writeFileSync(
      path.join(binDir, 'vp'),
      [
        '#!/usr/bin/env bash',
        `printf 'vp %s\\n' "$*" >> "${calls}"`,
        'case "$1" in',
        '  fmt) : > "' + formattedFlag + '" ; exit 0 ;;',
        '  check)',
        `    if [ -f "${formattedFlag}" ]; then exit 0; fi`,
        `    printf '%s\\n' "${checkOutput}"`,
        '    exit 1 ;;',
        'esac',
        'exit 0',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.chmodSync(path.join(binDir, 'vp'), 0o755);
    return {
      dir,
      binDir,
      calls,
      env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
    };
  }

  it('formats a formatting-only failure in SOURCE code itself, then re-checks', () => {
    // react-vite, verbatim: `code_quality` red on four unformatted source files,
    // the only remedy in evidence being `vp check --fix` — a shell command the
    // dispatched agent did not have. The repair agent burned 54 minutes and wrote
    // nothing. Everything else in that project was green (9 tests, clean build).
    const project = stubFormattingProject(
      'error: Formatting issues found\nsrc/App.tsx (3ms)\n\nFound formatting issues in 1 file'
    );
    try {
      const output = runBash(scriptPath, ['--skip-tests', '--skip-build'], {
        cwd: project.dir,
        stdio: 'pipe',
        env: project.env,
      });
      expect(output).toContain('Formatting-only failure (formatting)');
      expect(fs.readFileSync(project.calls, 'utf8')).toContain('vp fmt');
      expect(output).toContain('Code style, types, complexity');
    } finally {
      removeDir(project.dir);
    }
  });

  it('never auto-fixes when the report also carries a lint or type finding', () => {
    // The anti-weakening half. `vp check --fix` would silence the lint finding
    // along with the whitespace, so formatting is fixed and lint is NOT: the gate
    // must stay red.
    const project = stubFormattingProject(
      'error: Formatting issues found\nsrc/App.tsx (3ms)\nerror: Lint or type issues found\n  x src/App.tsx:1:1  lint/no-unused-vars  LINT-MUST-SURVIVE'
    );
    try {
      let status = 0;
      try {
        runBash(scriptPath, ['--skip-tests', '--skip-build'], {
          cwd: project.dir,
          stdio: 'pipe',
          env: project.env,
        });
      } catch (error: any) {
        status = typeof error.status === 'number' ? error.status : 1;
      }
      expect(status).toBe(1);
      const calls = fs.existsSync(project.calls) ? fs.readFileSync(project.calls, 'utf8') : '';
      expect(calls).not.toContain('vp fmt');
    } finally {
      removeDir(project.dir);
    }
  });

  it('removes the failure log when the gate passes', () => {
    // A green gate sitting next to the previous failure's log reads as current
    // evidence. A real audit had to explain it away in its own report.
    const project = failingCheckProject('  x src/App.tsx:3:1  FIXME-flaggable');
    const logPath = path.join(project.evidenceDir, 'quality-gate.log');
    try {
      runFailing(project);
      expect(fs.existsSync(logPath)).toBe(true);

      // Flip the stub so `vp check` passes and the gate can reach its evidence write.
      fs.writeFileSync(path.join(project.dir, 'fakebin/vp'), '#!/usr/bin/env bash\nexit 0\n', 'utf8');
      runBash(scriptPath, [`--evidence-dir=${project.evidenceDir}`, '--skip-tests', '--skip-build'], {
        cwd: project.dir,
        stdio: 'pipe',
        env: project.env,
      });

      expect(fs.existsSync(logPath)).toBe(false);
    } finally {
      removeDir(project.dir);
    }
  });

  it('does not grow the state history when only the failure output changes', () => {
    // The history trail is append-only on STATE changes. Folding the tool output
    // into that comparison would append a line per run (paths, line numbers,
    // counts all drift) and make the trail useless.
    const project = failingCheckProject('  x src/App.tsx:3:1  FIXME-first-run');
    try {
      runFailing(project);
      fs.writeFileSync(
        path.join(project.dir, 'fakebin/vp'),
        ['#!/usr/bin/env bash', 'case "$*" in', '  check*) echo "  x src/App.tsx:99:1  FIXME-second-run" ; exit 1 ;;', 'esac', 'exit 0', ''].join('\n'),
        'utf8'
      );
      runFailing(project);

      const history = fs
        .readFileSync(path.join(project.evidenceDir, 'quality-gate.history.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean);
      expect(history).toHaveLength(1);
      // The single entry is the FIRST run: the second was suppressed because the
      // state did not change, even though the tool printed something different.
      expect(history[0]).toContain('FIXME-first-run');
      expect(history[0]).not.toContain('FIXME-second-run');
    } finally {
      removeDir(project.dir);
    }
  });

  describe('the formatter cannot be switched off through an ignore file', () => {
    // `vp check` reads `.prettierignore` and `.gitignore`, so an entry there is
    // `ignorePatterns` through another door. A real run created an UNTRACKED
    // `.prettierignore` — legitimately, to stop the formatter rewriting the
    // auditor's report — and nothing audited what else it could exclude.
    const runWithIgnore = (contents: string): { status: number; output: string } => {
      const dir = makeGitProject({ 'vitest.config.ts': 'export default {};\n' });
      try {
        fs.writeFileSync(path.join(dir, '.prettierignore'), contents, 'utf8');
        try {
          runBash(scriptPath, ['--skip-tests', '--skip-build'], { cwd: dir, stdio: 'pipe' });
          return { status: 0, output: '' };
        } catch (error: any) {
          return { status: error.status, output: `${error.stdout ?? ''}${error.stderr ?? ''}` };
        }
      } finally {
        removeDir(dir);
      }
    };

    it('flags an entry that excludes the whole application', () => {
      const { status, output } = runWithIgnore('# audit artifacts\nspecs/*/evidence/\nsrc/\n');
      expect(status).toBe(1);
      expect(output).toContain('ANTI-TAMPERING VIOLATION');
      expect(output).toContain('.prettierignore');
    });

    it('allows a narrow carve-out and the generated trees', () => {
      // Excluding an audit artifact or one legacy folder is a decision, not a
      // bypass: only a pattern that covers ALL of src is a violation.
      const { output } = runWithIgnore('specs/*/evidence/\nsrc/legacy/\ndist/\n');
      expect(output).not.toContain('ANTI-TAMPERING VIOLATION');
    });
  });

  describe('anti-tampering audits additions, not only deletions', () => {
    // `vitest.config.ts`, not `vite.config.ts`: the latter is now a protected
    // blast-radius file, so any edit there dies at that gate first and never
    // reaches this check. This check is the only guard left for the config files
    // that are not protected outright, so that is what it is tested against.
    const GATE_CONFIG = "export default { test: { globals: true } };\n";

    const runOnConfig = (next: string): { status: number; output: string } => {
      const dir = makeGitProject({ 'vitest.config.ts': GATE_CONFIG });
      try {
        fs.writeFileSync(path.join(dir, 'vitest.config.ts'), next, 'utf8');
        try {
          runBash(scriptPath, ['--skip-tests', '--skip-build'], { cwd: dir, stdio: 'pipe' });
          return { status: 0, output: '' };
        } catch (error: any) {
          return { status: error.status, output: `${error.stdout ?? ''}${error.stderr ?? ''}` };
        }
      } finally {
        removeDir(dir);
      }
    };

    it('flags an exclusion added to the gate config', () => {
      // The deletion check greps `-` lines. One added `ignorePatterns` takes whole
      // trees away from the linter and the formatter, so the gate grades an empty
      // set and reports green — and nothing was deleted.
      const { status, output } = runOnConfig(
        "export default { lint: { ignorePatterns: ['src/**'] } };\n"
      );
      expect(status).toBe(1);
      expect(output).toContain('ANTI-TAMPERING VIOLATION');
      expect(output).toContain('ignorePatterns');
    });

    it('flags the type check being switched off', () => {
      const { status, output } = runOnConfig(
        "export default { test: { globals: true }, lint: { options: { typeCheck: false } } };\n"
      );
      expect(status).toBe(1);
      expect(output).toContain('ANTI-TAMPERING VIOLATION');
    });

    it('flags a quality rule retuned to off', () => {
      const { status, output } = runOnConfig(
        "export default { test: { globals: true }, lint: { rules: { 'max-depth': 'off' } } };\n"
      );
      expect(status).toBe(1);
      expect(output).toContain('ANTI-TAMPERING VIOLATION');
    });

    it('does not flag a legitimate addition', () => {
      // The jsdom test block is exactly what a real run added, and exactly what the
      // template now ships. "The project needs a test config" is not tampering.
      const { output } = runOnConfig(
        "export default { test: { environment: 'jsdom', globals: true } };\n"
      );
      expect(output).not.toContain('ANTI-TAMPERING VIOLATION');
    });
  });
});
