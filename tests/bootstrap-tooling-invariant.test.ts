import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';

/**
 * The invariant: `bootstrap-project-env.sh` never leaves a file it wrote
 * uncommitted, in ANY profile, on ANY framework, with either `has_ui` value.
 *
 * The bug this locks down shipped in 2.2.2 and killed a run (nextjs-app): the
 * script materializes `playwright.design.config.ts` and
 * `tests/design/design-audit.spec.ts`, both `PROTECTED_PATTERNS`, but only
 * committed when `.specify/` or a gate config was dirty. In a repository whose
 * first bootstrap had already committed `.specify/`, the second one wrote both
 * files, found `.specify/` clean, and committed nothing. The next quality gate
 * then failed at `blast_radius` — "Modification to protected tooling/gate file
 * detected" — before it read a line of application code, and neither editing nor
 * deleting those files is legal.
 *
 * Enumerating profiles cannot prove the class is gone, so this test asserts the
 * OUTCOME with the real gate: after two bootstrap runs, `check-blast-radius.sh
 * --check-scope` must pass. A new template, a new profile or a new materialized
 * file is covered by construction.
 */
const root = path.resolve(__dirname, '..');
const bootstrapScript = path.join(root, 'scripts/bootstrap-project-env.sh');
const blastRadiusScript = path.join(root, 'scripts/check-blast-radius.sh');
const templatesDir = path.join(root, 'templates');

/** Run a script and return `{ status, stdout, stderr }` without throwing. */
function runScript(
  script: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = runBash(script, args, { cwd, stdio: 'pipe', env }) as string;
    return { status: 0, stdout, stderr: '' };
  } catch (error: any) {
    return {
      status: typeof error.status === 'number' ? error.status : 1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    };
  }
}

type Case = {
  name: string;
  profile?: string;
  hasUi: boolean;
  /** Framework config that makes the bootstrap detect a non-Vite toolchain. */
  frameworkFile?: string;
};

const CASES: Case[] = [
  { name: 'react + has_ui', profile: 'react', hasUi: true },
  { name: 'react + no ui', profile: 'react', hasUi: false },
  { name: 'vanilla + has_ui', profile: 'vanilla', hasUi: true },
  { name: 'vanilla + no ui', profile: 'vanilla', hasUi: false },
  { name: 'fullstack + has_ui', profile: 'fullstack', hasUi: true },
  { name: 'api + no ui', profile: 'api', hasUi: false },
  // An undeclared profile is resolved from the tree; both resolutions are legal.
  { name: 'undeclared profile, has_ui', hasUi: true },
  { name: 'undeclared profile, no ui', hasUi: false },
  // Non-Vite frameworks pick the agnostic config and a different server runtime.
  { name: 'next + has_ui', hasUi: true, frameworkFile: 'next.config.mjs' },
  { name: 'nuxt + has_ui', hasUi: true, frameworkFile: 'nuxt.config.ts' },
  { name: 'astro + has_ui', hasUi: true, frameworkFile: 'astro.config.mjs' },
  { name: 'remix + no ui', hasUi: false, frameworkFile: 'remix.config.js' },
  { name: 'sveltekit + has_ui', hasUi: true, frameworkFile: 'svelte.config.js' },
];

describe('bootstrap leaves no tooling of its own uncommitted (all profiles)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-invariant-'));
  });

  afterEach(() => {
    removeDir(dir);
  });

  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });

  it.each(CASES.map((testCase) => [testCase.name, testCase] as const))(
    '%s',
    (_name, testCase) => {
      // An install that already landed and was committed: `.specify/` is clean,
      // which is exactly the state in which the old commit condition went false.
      const scriptsDir = path.join(dir, '.specify/scripts/bash');
      fs.mkdirSync(scriptsDir, { recursive: true });
      fs.copyFileSync(blastRadiusScript, path.join(scriptsDir, 'check-blast-radius.sh'));
      fs.copyFileSync(
        path.join(root, 'scripts/check-blast-radius.mjs'),
        path.join(scriptsDir, 'check-blast-radius.mjs')
      );
      fs.copyFileSync(
        path.join(root, 'scripts/gate-shared.mjs'),
        path.join(scriptsDir, 'gate-shared.mjs')
      );
      fs.cpSync(templatesDir, path.join(dir, '.specify/templates'), { recursive: true });

      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify(
          { name: 'fixture', scripts: { dev: 'vp dev', build: 'vp build', test: 'vp test' } },
          null,
          2
        ),
        'utf8'
      );
      if (testCase.frameworkFile) {
        fs.writeFileSync(path.join(dir, testCase.frameworkFile), 'export default {};\n', 'utf8');
      }

      const designsDir = path.join(dir, 'specs/001-fixture/designs');
      if (testCase.hasUi) {
        fs.mkdirSync(designsDir, { recursive: true });
        fs.writeFileSync(path.join(designsDir, 'tokens.css'), ':root { --a: #000; }\n', 'utf8');
      }

      git('init', '-q');
      git('add', '-A');
      git('commit', '-qm', 'existing project');

      // Hermetic: the machine-global `vp` must not decide the outcome of this
      // test. Formatting is covered by its own tests.
      const binDir = path.join(dir, '.fakebin');
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(path.join(binDir, 'vp'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
      const env = {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      };

      const args = [`--root=${dir}`, `--has-ui=${testCase.hasUi ? 'true' : 'false'}`];
      if (testCase.profile) args.push(`--profile=${testCase.profile}`);
      if (testCase.hasUi) args.push(`--designs-dir=${designsDir}`);

      runBash(bootstrapScript, args, { cwd: dir, stdio: 'pipe', env });
      // `reset_breaker` re-runs this script, and the second run is the one that
      // failed in nextjs-app.
      const second = runBash(bootstrapScript, args, { cwd: dir, stdio: 'pipe', env });

      // 1. The script itself must not report its own output as uncommitted.
      expect(second).not.toContain("bootstrap's own output is still uncommitted");

      // 2. No tooling path is left untracked/modified.
      const leftover = git(
        'status',
        '--porcelain',
        '--',
        'AGENTS.md',
        'playwright.design.config.ts',
        'tests/design',
        'vite.config.ts',
        'vitest.config.ts'
      ).trim();
      expect(leftover, `${testCase.name} left tooling dirty`).toBe('');

      // 3. Non-vacuous: on a UI feature the protected assets really were written
      //    and really are tracked.
      if (testCase.hasUi) {
        expect(fs.existsSync(path.join(dir, 'playwright.design.config.ts'))).toBe(true);
        expect(git('ls-files', 'playwright.design.config.ts')).toContain(
          'playwright.design.config.ts'
        );
      }

      // 4. The gate that actually failed, for real, from the project root.
      const result = runScript(
        path.join(scriptsDir, 'check-blast-radius.sh'),
        ['--scope=src/features/x', '--check-scope'],
        dir,
        env
      );
      expect(
        result.status,
        `${testCase.name} -> blast radius exit ${result.status}\n${result.stdout}${result.stderr}`
      ).toBe(0);
    }
  );
});
