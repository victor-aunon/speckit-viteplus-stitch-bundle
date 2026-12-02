import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PROTECTED_PATTERNS } from '../scripts/gate-shared.mjs';
import { PROTECTED_PATTERNS as QUALITY_PROTECTED } from '../scripts/check-quality-gate.mjs';

/**
 * The formatter must never ask for a file the anti-tampering gate forbids editing.
 *
 * Both real runs hit this dead end: `vp check` reported
 * `tests/design/design-audit.spec.ts` (materialized unformatted by bootstrap),
 * the prescribed `vp check --fix` rewrote it, and `check-blast-radius.sh` then
 * failed with "Modification to protected tooling/gate file detected". The file
 * that could exclude it from formatting, `vite.config.ts`, is protected too, so
 * no edit inside the project could satisfy both gates.
 */
const root = path.resolve(__dirname, '..');

const read = (relative: string): string =>
  fs.readFileSync(path.join(root, relative), 'utf8');

describe('protected tooling vs the formatter', () => {
  const blastRadius = read('scripts/check-blast-radius.mjs');
  const qualityGate = read('scripts/check-quality-gate.mjs');

  it('shares a single PROTECTED_PATTERNS source of truth across both gates', () => {
    // Both gates import PROTECTED_PATTERNS from `./gate-shared.mjs` so drift is
    // impossible by construction.
    expect(blastRadius).toContain('PROTECTED_PATTERNS');
    expect(blastRadius).toContain('./gate-shared.mjs');
    expect(qualityGate).toContain('isProtectedPath');
    expect(qualityGate).toContain('./gate-shared.mjs');
    expect(QUALITY_PROTECTED).toBe(PROTECTED_PATTERNS);
  });

  it('excludes every protected tooling path from the formatter', () => {
    // What bootstrap materializes as tooling and never formats itself: the
    // vendored visual audit and its Playwright policy.
    const mustBeIgnored = ['tests/design/**', 'playwright.design.config.ts'];

    for (const template of [
      'templates/vite.config.ts.tmpl',
      'templates/vite.config.vanilla.ts.tmpl',
      'templates/vite.config.agnostic.ts.tmpl',
    ]) {
      const source = read(template);
      for (const ignored of mustBeIgnored) {
        expect(source, `${template} must ignore ${ignored}`).toContain(`'${ignored}'`);
      }
      // The ignore list has to feed BOTH the linter and the formatter.
      expect(source, `${template} must wire fmt.ignorePatterns`).toMatch(
        /fmt:\s*\{[^}]*ignorePatterns:\s*IGNORED_GENERATED_PATHS/s
      );
    }
  });

  it('ignores prose and the package manifest, which the agent may not edit', () => {
    // `specs/*.md` and `AGENTS.md` are written by the workflow; `package.json` is
    // written by `npm pkg set` and the reconciler, and the repair prompt forbids
    // file-tool edits to it. Grading their formatting asks a scoped agent for an
    // edit it is not allowed to make (react-vite: nine prose/JSON files, zero
    // lines of code).
    const mustBeIgnored = ['*.md', '**/*.md', 'package.json'];

    for (const template of [
      'templates/vite.config.ts.tmpl',
      'templates/vite.config.vanilla.ts.tmpl',
      'templates/vite.config.agnostic.ts.tmpl',
    ]) {
      const source = read(template);
      for (const ignored of mustBeIgnored) {
        expect(source, `${template} must ignore ${ignored}`).toContain(`'${ignored}'`);
      }
    }

    // Already-installed projects keep their own `vite.config.ts`, so the gate has
    // to be able to resolve the same case without a reinstall.
    expect(qualityGate).toContain('unformattedDocsOnly');
    // The message is composed from `autoFormatReason`, so assert the two halves.
    expect(qualityGate).toContain('Formatting-only failure');
    expect(qualityGate).toContain("autoFormatReason = 'documentation/manifest'");
    expect(qualityGate).toContain("autoFormatReason = 'formatting'");
  });

  it('names the dead end instead of prescribing --fix', () => {
    // The message is the product here: an agent that reads "run vp check --fix"
    // burns a whole repair window on an impossible task.
    expect(qualityGate).toContain('code_quality_protected_formatting');
    expect(qualityGate).toContain('STOP and escalate to a human');
  });
});
