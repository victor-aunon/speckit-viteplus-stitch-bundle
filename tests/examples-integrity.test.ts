import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runBash } from './helpers/bash.js';

describe('Examples Reference Architecture Integrity', () => {
  const root = path.resolve(__dirname, '..');
  const examplesDir = path.resolve(root, 'examples');
  const envGateScript = path.join(root, 'scripts/check-env-config.sh');

  const expectedExamples = [
    { id: '1-api-service', hasUi: false },
    { id: '2-react-vite', hasUi: true },
    { id: '3-nextjs-app', hasUi: true },
    { id: '4-vanilla-web', hasUi: true },
  ];

  it('should contain all 4 clean archetypes with required files and English spec-input', () => {
    for (const eg of expectedExamples) {
      const dir = path.join(examplesDir, eg.id);
      expect(fs.existsSync(dir), `Directory ${eg.id} should exist`).toBe(true);

      const readmePath = path.join(dir, 'README.md');
      expect(fs.existsSync(readmePath), `${eg.id}/README.md should exist`).toBe(true);

      const gitignorePath = path.join(dir, '.gitignore');
      expect(fs.existsSync(gitignorePath), `${eg.id}/.gitignore should exist`).toBe(true);

      const pkgPath = path.join(dir, 'package.json');
      expect(fs.existsSync(pkgPath), `${eg.id}/package.json should exist`).toBe(true);

      const envPath = path.join(dir, 'src/config/env.ts');
      expect(fs.existsSync(envPath), `${eg.id}/src/config/env.ts should exist`).toBe(true);

      const specInputPath = path.join(dir, 'spec.input.txt');
      expect(fs.existsSync(specInputPath), `${eg.id}/spec.input.txt should exist`).toBe(true);

      const specContent = fs.readFileSync(specInputPath, 'utf8');
      expect(specContent).toContain('Context & Purpose');
      expect(specContent).toContain('Key Acceptance Criteria');
      expect(specContent).toContain('Technical Constraints');

      // Verify that no leftover pre-implemented feature files pollute the clean example starters
      expect(fs.existsSync(path.join(dir, 'src/features')), `${eg.id} should start clean without src/features`).toBe(false);
      expect(fs.existsSync(path.join(dir, 'specs')), `${eg.id} should start clean without specs/`).toBe(false);
    }
  });

  it('keeps every example .gitignore an explicit deny-list, never a catch-all', () => {
    // A `*` + `!negation` whitelist hides everything the agent creates from
    // `git status` and `git ls-files --others`, which blinds check-blast-radius.sh
    // and the anti-tampering scan (an untracked @ts-ignore becomes invisible) and
    // makes `git add .specify` a no-op, so the tooling baseline commit silently
    // never happens. Both were measured, not assumed.
    for (const eg of expectedExamples) {
      const ignorePath = path.join(examplesDir, eg.id, '.gitignore');
      const rules = fs
        .readFileSync(ignorePath, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'));

      expect(rules, `${eg.id}/.gitignore must not use a catch-all`).not.toContain('*');
      expect(
        rules.filter((rule) => rule.startsWith('!')),
        `${eg.id}/.gitignore must not rely on negation whitelisting`
      ).toEqual([]);

      // Artifacts and machine-local v3 workflow state that must never reach a baseline commit.
      for (const required of [
        'node_modules/',
        'dist/',
        '.specify/workflows/runs/',
        '.specify/telemetry.jsonl',
        '.specify/.repair-loop/',
        '.specify/.gate-cache/',
        '.specify/.active-feature',
        '.specify/.pre-specify-specs.json',
        '.specify/.circuit-breaker-state',
        'playwright-report/',
        'test-results/',
      ]) {
        expect(rules, `${eg.id}/.gitignore must ignore ${required}`).toContain(required);
      }

      // Work the gates must be able to see. Ignoring these would make every diff
      // look clean no matter what the agent did.
      for (const forbidden of ['src/', 'specs/', 'tests/', 'src/config/']) {
        expect(rules, `${eg.id}/.gitignore must not ignore ${forbidden}`).not.toContain(
          forbidden
        );
      }
    }
  });

  it('aligns spec.input.txt contracts with src/config/env.ts, feature pinning, and README scope', () => {
    for (const eg of expectedExamples) {
      const egDir = path.join(examplesDir, eg.id);
      const specContent = fs.readFileSync(path.join(egDir, 'spec.input.txt'), 'utf8');
      const envContent = fs.readFileSync(path.join(egDir, 'src/config/env.ts'), 'utf8');
      const readmeContent = fs.readFileSync(path.join(egDir, 'README.md'), 'utf8');

      // 1. Never hardcode a static non-placeholder `specs/<slug>/` path that collides with v3 pin-feature (`specs/001-.../`).
      const hardcodedSpecs = [...specContent.matchAll(/\bspecs\/(?!<feature>)([a-z0-9_-]+)\//gi)];
      expect(
        hardcodedSpecs.map((m) => m[0]),
        `${eg.id}/spec.input.txt must use specs/<feature>/ instead of hardcoded slug`
      ).toEqual([]);

      // 2. Every env var explicitly listed alongside src/config/env.ts in spec.input.txt must be exported by env.ts.
      for (const line of specContent.split('\n')) {
        if (!line.includes('src/config/env.ts')) continue;
        const parenMatch = /\(([A-Z0-9_,\s]+)\)/.exec(line);
        if (!parenMatch) continue;
        const vars = parenMatch[1]
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        for (const varName of vars) {
          expect(
            envContent,
            `${eg.id}/src/config/env.ts must declare ${varName} required by spec.input.txt`
          ).toContain(varName);
        }
      }

      // 3. Every `src/features/<slice>` or `src/app/<route>` path mandated in spec.input.txt must be covered by README `-i scope="..."`.
      const scopeMatch = /-i\s+scope="([^"]+)"/.exec(readmeContent);
      expect(scopeMatch, `${eg.id}/README.md must declare -i scope="..."`).not.toBeNull();
      const declaredScopes = scopeMatch![1]
        .split(',')
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean);

      for (const pathMatch of specContent.matchAll(/\b(src\/(?:features|app)\/[a-z0-9_-]+)/g)) {
        const requiredPrefix = pathMatch[1];
        expect(
          declaredScopes.some(
            (scope) => requiredPrefix.startsWith(scope) || scope.startsWith(requiredPrefix)
          ),
          `${eg.id}: spec path '${requiredPrefix}' must be covered by README scope '${scopeMatch![1]}'`
        ).toBe(true);
      }
    }
  });

  it('should pass check-env-config.sh for all 4 example archetypes', () => {
    for (const eg of expectedExamples) {
      const egDir = path.join(examplesDir, eg.id);
      const envConfigFile = path.join(egDir, 'src/config/env.ts');
      const output = runBash(
        envGateScript,
        [`--path=${egDir}`, `--env-config=${envConfigFile}`],
        {
          cwd: egDir,
          stdio: 'pipe',
        }
      );
      expect(output).toContain('PASSED');
    }
  });
});
