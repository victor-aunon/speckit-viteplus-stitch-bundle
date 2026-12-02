import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The visual gate has to be flexible without becoming decorative.
 *
 * Two real runs shaped this. The first failed a finished feature because the app
 * persisted in `localStorage` and the audit only knew how to mock HTTP: the page
 * rendered empty, 235 px shorter than the design master, and no edit to the app
 * could change that. The second failed because the audit hardcoded a 5 %
 * tolerance in the assertion, silently overriding `SPECIFY_DESIGN_TOLERANCE` from
 * the Playwright config.
 *
 * So: seed what the screen needs, let the manifest choose the tolerance, and make
 * a mismatch mean "failure" only when the comparison was fair.
 */
const root = path.resolve(__dirname, '..');
const read = (relative: string): string => fs.readFileSync(path.join(root, relative), 'utf8');

describe('design audit flexibility', () => {
  const audit = read('templates/design-audit.spec.ts.tmpl');
  const gate = read('scripts/verify-stitch-design.mjs');
  const manifest = read('templates/routes-manifest.json.tmpl');

  it('seeds client-side persistence before navigating', () => {
    // `fixtures` mocks HTTP; a localStorage SPA never calls those URLs.
    expect(audit).toContain('addInitScript');
    expect(audit).toContain('localStorage');
    expect(audit).toContain('sessionStorage');
    // The seed has to be installed before the page boots, or the app reads empty.
    const seedAt = audit.indexOf('addInitScript');
    const firstGoto = audit.indexOf("await page.goto(screen.route || '/')");
    expect(seedAt).toBeGreaterThan(-1);
    expect(seedAt).toBeLessThan(firstGoto);
  });

  it('does not hardcode the tolerance, so the config and the manifest can choose', () => {
    // The bug: `maxDiffPixelRatio: 0.05` in the assertion made
    // `SPECIFY_DESIGN_TOLERANCE` a dead letter.
    expect(audit).not.toContain('maxDiffPixelRatio: 0.05,');
    expect(audit).toContain('tolerance.maxDiffPixelRatio');
    expect(audit).toContain('tolerance.maxDiffPixels');
    expect(audit).toContain('tolerance.threshold');
  });

  it('fails only when the comparison was fair, and records the rest', () => {
    // Fair = the screen declared a seed, so the app was given the data the design
    // shows. Without one, a mismatch is a warning: printed, stored in
    // stitch-design.json, never a silent pass.
    expect(audit).toContain("onMismatch");
    expect(audit).toContain("declaresSeed");
    expect(audit).toMatch(/declaresSeed\s*\?\s*'fail'\s*:\s*'warn'/);
    expect(audit).toContain('[DESIGN-AUDIT] warning:');
    expect(gate).toContain('[DESIGN-AUDIT] warning:');
    expect(gate).toContain('EV_WARNINGS');
    expect(gate).toContain('warnings:');
  });

  it('lets the manifest state the policy once, with per-screen overrides', () => {
    // Repeating tolerance/onMismatch/masks on every screen is how a manifest
    // drifts; one screen stays lenient because nobody copied the strict values.
    expect(audit).toContain('function resolveScreen');
    expect(audit).toContain('manifestDefaults');
    expect(audit).toMatch(/tolerance: \{ \.\.\.\(base\.tolerance \|\| \{\}\)/);
  });

  it('reports the pixel ratio, not only the size delta', () => {
    // A real run was reported as "2 px off" while the two renders were different
    // designs: 1030 vs 1032 tall, a quarter of the pixels different. The size guard
    // fired first and hid the bigger number.
    expect(audit).toContain('of all image pixels are different');
    expect(audit).toContain('pixelNote');
    expect(audit).toContain('limits:');
    // And the tolerated path still exists, so nothing falls through silently.
    expect(audit).toContain('[DESIGN-AUDIT] warning:');
    expect(audit).toMatch(/if \(onMismatch === 'fail'\) \{/);
  });

  it('never tolerates a structural (size) difference, whatever the policy', () => {
    // A tolerated mismatch may absorb antialiasing; it must not absorb missing or
    // extra content. Real numbers from a Next run that was wrongly tolerated:
    // 1440x1032 vs 1440x900 (8 %) and 360x1663 vs 360x1981 (13 %).
    expect(audit).toContain('sizeToleranceRatio');
    expect(audit).toContain('Expected an image');
    expect(audit).toMatch(/throw new Error\(\s*`screen \$\{screen\.id\}: layout does not match/);
  });

  it('documents the fields a manifest needs to seed a screen', () => {
    const parsed = JSON.parse(manifest);
    const screen = parsed.screens[0];
    expect(screen.storage).toBeDefined();
    expect(Object.keys(screen.storage)).toContain('localStorage');
    expect(screen.tolerance).toBeDefined();
  });
});
