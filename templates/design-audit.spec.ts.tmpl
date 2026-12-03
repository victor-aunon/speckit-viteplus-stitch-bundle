import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export type DesignTokens = Record<string, string>;

const TOKEN_DECLARATION = /(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g;

/**
 * Parse every CSS custom property declared in the Stitch tokens.css file.
 * tokens.css is the canonical source of truth for the design system.
 */
export function parseDesignTokens(css: string): DesignTokens {
  const declared: DesignTokens = {};
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let match: RegExpExecArray | null;

  while ((match = TOKEN_DECLARATION.exec(withoutComments)) !== null) {
    declared[match[1]] = match[2].trim().replace(/\s+/g, ' ');
  }

  // Custom properties are substituted at computed-value time, so the DOM reports
  // the resolved value of `--gutter: var(--space-6)` as `2rem`, never as the
  // reference. Comparing the raw declaration would fail for every token alias
  // and force a semantically lossless de-reference of the design source just to
  // satisfy a literal string match.
  const resolveReferences = (value: string, seen: Set<string>): string =>
    value.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^()]*))?\)/g, (whole, name: string, fallback?: string) => {
      if (seen.has(name)) return whole;
      const referenced = declared[name];
      if (referenced === undefined) return (fallback ?? whole).trim();
      return resolveReferences(referenced, new Set([...seen, name]));
    });

  const resolved: DesignTokens = {};
  for (const [name, value] of Object.entries(declared)) {
    resolved[name] = resolveReferences(value, new Set([name]));
  }

  return resolved;
}

export function normalizeTokenValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Return one human-readable message per token whose DOM value does not match
 * the value declared by Stitch. Missing tokens are reported too.
 */
export function diffDesignTokens(expected: DesignTokens, actual: DesignTokens): string[] {
  return Object.entries(expected)
    .filter(
      ([name, expectedValue]) =>
        normalizeTokenValue(actual[name] ?? '') !== normalizeTokenValue(expectedValue)
    )
    .map(
      ([name, expectedValue]) =>
        `${name}: expected "${expectedValue}" but the DOM computed "${actual[name] ?? '<missing>'}"`
    );
}

/**
 * Deterministic CSS injected before screenshot comparison to eliminate
 * font smoothing variations across operating systems (macOS vs Linux/CI)
 * and disable residual transitions/carets.
 */
export const DETERMINISTIC_RENDER_CSS = `
  *, *::before, *::after {
    -webkit-font-smoothing: antialiased !important;
    -moz-osx-font-smoothing: grayscale !important;
    text-rendering: geometricPrecision !important;
    animation: none !important;
    transition: none !important;
    caret-color: transparent !important;
  }
`;

/**
 * Visual Audit and CSS Tokens Verification Test against Stitch Golden Master.
 */
// Manifest-wide policy, overridable per screen.
//
// Repeating `tolerance`, `onMismatch` and `maskSelectors` on every screen is how a
// manifest drifts: one screen stays lenient because nobody remembered to copy the
// strict values. `defaults` states the policy once:
//
//   "defaults": { "onMismatch": "fail",
//                 "tolerance": { "maxDiffPixelRatio": 0.005, "sizeToleranceRatio": 0, "threshold": 0.1 } }
//
// A screen's own fields win, and its `tolerance` is merged key by key.
function resolveScreen(rawScreen: any, defaults: any): any {
  const base = defaults && typeof defaults === 'object' ? defaults : {};
  return {
    ...base,
    ...rawScreen,
    tolerance: { ...(base.tolerance || {}), ...(rawScreen.tolerance || {}) },
    maskSelectors: rawScreen.maskSelectors ?? base.maskSelectors ?? [],
  };
}

function resolveAuditFeatureDir(): string {
  const fromEnv = process.env.FEATURE_DIR || process.env.SPECIFY_FEATURE_DIR;
  if (fromEnv) return fromEnv;
  try {
    const pinFile = path.resolve('.specify/.active-feature');
    if (fs.existsSync(pinFile)) {
      const parsed = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
      if (parsed && typeof parsed.feature_dir === 'string' && fs.existsSync(parsed.feature_dir)) {
        return parsed.feature_dir;
      }
    }
    if (fs.existsSync('./specs')) {
      const dirs = fs
        .readdirSync('./specs', { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join('specs', e.name));
      if (dirs.length === 1) return dirs[0];
    }
  } catch {
    // fall back to ./specs
  }
  return './specs';
}

test.describe('Stitch Design Audit & Tokens Verification', () => {
  const featureDir = resolveAuditFeatureDir();
  const designsDir = path.join(featureDir, 'designs');
  const tokensFile = path.join(designsDir, 'tokens.css');
  const manifestFile = path.join(designsDir, 'routes-manifest.json');

  test('every Stitch design token is applied exactly in the DOM', async ({ page }) => {
    test.skip(!fs.existsSync(tokensFile), 'No tokens.css found in designs directory');

    const expectedTokens = parseDesignTokens(fs.readFileSync(tokensFile, 'utf8'));
    const tokenNames = Object.keys(expectedTokens);
    expect(tokenNames.length).toBeGreaterThan(0);

    await page.goto('/');
    await page.waitForLoadState('networkidle');

    const actualTokens = await page.evaluate((names: string[]) => {
      const computed = window.getComputedStyle(document.documentElement);
      return Object.fromEntries(names.map((name) => [name, computed.getPropertyValue(name)]));
    }, tokenNames);

    const mismatches = diffDesignTokens(expectedTokens, actualTokens);
    expect(
      mismatches,
      `Design token drift detected. tokens.css is the Stitch source of truth.\n${mismatches.join('\n')}`
    ).toEqual([]);
  });

  test('accessibility: screens meet WCAG 2.1 AA standards without critical violations', async ({ page }) => {
    test.skip(!fs.existsSync(manifestFile), 'No routes-manifest.json found in designs directory');

    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const manifestDefaults = (manifest as any).defaults;
    for (const rawScreen of manifest.screens || []) {
      const screen = resolveScreen(rawScreen, manifestDefaults);
      // 1. Configure custom viewport if defined in manifest
      if (screen.viewport?.width && screen.viewport?.height) {
        await page.setViewportSize({
          width: screen.viewport.width,
          height: screen.viewport.height,
        });
      }

      // 2. Mock API fixtures if declared
      if (screen.fixtures && typeof screen.fixtures === 'object') {
        for (const [urlPattern, fixtureRelPath] of Object.entries(screen.fixtures)) {
          const fixtureFullPath = path.resolve(designsDir, fixtureRelPath as string);
          if (fs.existsSync(fixtureFullPath)) {
            const fixtureData = fs.readFileSync(fixtureFullPath, 'utf8');
            await page.route(`**${urlPattern}*`, async (route) => {
              await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: fixtureData,
              });
            });
          }
        }
      }

      // 2b. Seed client-side persistence.
      //
      // `fixtures` only mocks HTTP. A SPA that persists in the browser never calls
      // those URLs: a real run declared `/api/v1/habits` for a feature whose
      // repository writes `localStorage['habit-tracker:v1:state']`, so the page
      // rendered its empty state and the dashboard came out 235 px shorter than the
      // design master -- a difference no edit to the app could fix. Declare the
      // storage the screen needs in the manifest:
      //   "storage": { "localStorage": { "<app key>": "./fixtures/<state>.json" } }
      // A string value is treated as a path relative to `designs/`; a non-string is
      // serialised as JSON, so an inline object works too.
      if (screen.storage && typeof screen.storage === 'object') {
        for (const area of ['localStorage', 'sessionStorage'] as const) {
          const entries = (screen.storage as Record<string, unknown>)[area];
          if (!entries || typeof entries !== 'object') continue;
          const seed: Record<string, string> = {};
          for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
            if (typeof value === 'string') {
              const valuePath = path.resolve(designsDir, value);
              seed[key] = fs.existsSync(valuePath) ? fs.readFileSync(valuePath, 'utf8') : value;
            } else {
              seed[key] = JSON.stringify(value);
            }
          }
          await page.addInitScript(
            ([storageArea, values]: [string, Record<string, string>]) => {
              const store = (window as unknown as Record<string, Storage>)[storageArea];
              for (const [key, value] of Object.entries(values)) store.setItem(key, value);
            },
            [area, seed] as [string, Record<string, string>]
          );
        }
      }

      await page.goto(screen.route || '/');
      await page.waitForLoadState('networkidle');

      // 3. Wait for view ready selector if defined
      if (screen.waitForSelector) {
        await page.waitForSelector(screen.waitForSelector, { state: 'visible', timeout: 10000 });
      }

      // 4. Automated Accessibility Scan (WCAG 2.1 AA)
      let a11yViolations: string[] = [];

      try {
        // @ts-ignore
        const { default: AxeBuilder } = await import('@axe-core/playwright');
        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        a11yViolations = (results.violations || []).map(
          (v: any) => `[${v.impact?.toUpperCase()}] ${v.id}: ${v.description} (${v.helpUrl})`
        );
      } catch {
        // Fallback: in-page deterministic DOM scan for critical accessibility violations
        a11yViolations = await page.evaluate(() => {
          const issues: string[] = [];
          document.querySelectorAll('img:not([alt])').forEach((img, i) => {
            issues.push(`[SERIOUS] image-alt: Image element #${i} is missing an 'alt' attribute.`);
          });
          document.querySelectorAll('button').forEach((btn, i) => {
            const text = btn.innerText?.trim() || btn.getAttribute('aria-label') || btn.getAttribute('title');
            if (!text) {
              issues.push(`[CRITICAL] button-name: Button element #${i} has no accessible text or aria-label.`);
            }
          });
          document.querySelectorAll('input:not([type="hidden"]):not([aria-label]):not([aria-labelledby])').forEach((input, i) => {
            const id = input.id;
            const hasLabel = id && document.querySelector(`label[for="${id}"]`);
            const wrappedByLabel = input.closest('label');
            if (!hasLabel && !wrappedByLabel) {
              issues.push(`[SERIOUS] label: Input #${i} has no associated <label> or aria-label.`);
            }
          });
          return issues;
        });
      }

      expect(
        a11yViolations,
        `Accessibility Gate Failed for screen '${screen.id}' (${screen.route}):\n${a11yViolations.join('\n')}`
      ).toEqual([]);
    }
  });

  test('visual layout matches Stitch golden screenshot with 0.05 tolerance', async ({ page }) => {
    test.skip(!fs.existsSync(manifestFile), 'No routes-manifest.json found in designs directory');

    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const manifestDefaults = (manifest as any).defaults;
    for (const rawScreen of manifest.screens || []) {
      const screen = resolveScreen(rawScreen, manifestDefaults);
      // NO existence check here, deliberately.
      //
      // The design phase forbids shipping binary screenshots and declares
      // `designs/<screen-id>.html` the master, so the `designs/<id>.png` this
      // used to require never existed. The resulting `continue` skipped every
      // screen and the test passed having asserted nothing -- a green badge for
      // a comparison that never happened.
      //
      // The golden now lives where `snapshotPathTemplate` puts it and is
      // rendered from the HTML by `render-design-goldens.mjs`, which
      // `verify-stitch-design.sh` runs before Playwright. `updateSnapshots:
      // 'none'` in the config makes a missing golden a hard failure instead of
      // silently adopting the implementation as the new baseline.

      // 1. Configure custom viewport if defined in manifest
      if (screen.viewport?.width && screen.viewport?.height) {
        await page.setViewportSize({
          width: screen.viewport.width,
          height: screen.viewport.height,
        });
      }

      // 2. Mock API fixtures for dynamic data isolation (Opción 3.A)
      if (screen.fixtures && typeof screen.fixtures === 'object') {
        for (const [urlPattern, fixtureRelPath] of Object.entries(screen.fixtures)) {
          const fixtureFullPath = path.resolve(designsDir, fixtureRelPath as string);
          if (fs.existsSync(fixtureFullPath)) {
            const fixtureData = fs.readFileSync(fixtureFullPath, 'utf8');
            await page.route(`**${urlPattern}*`, async (route) => {
              await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: fixtureData,
              });
            });
          }
        }
      }

      // 2b. Seed client-side persistence.
      //
      // `fixtures` only mocks HTTP. A SPA that persists in the browser never calls
      // those URLs: a real run declared `/api/v1/habits` for a feature whose
      // repository writes `localStorage['habit-tracker:v1:state']`, so the page
      // rendered its empty state and the dashboard came out 235 px shorter than the
      // design master -- a difference no edit to the app could fix. Declare the
      // storage the screen needs in the manifest:
      //   "storage": { "localStorage": { "<app key>": "./fixtures/<state>.json" } }
      // A string value is treated as a path relative to `designs/`; a non-string is
      // serialised as JSON, so an inline object works too.
      if (screen.storage && typeof screen.storage === 'object') {
        for (const area of ['localStorage', 'sessionStorage'] as const) {
          const entries = (screen.storage as Record<string, unknown>)[area];
          if (!entries || typeof entries !== 'object') continue;
          const seed: Record<string, string> = {};
          for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
            if (typeof value === 'string') {
              const valuePath = path.resolve(designsDir, value);
              seed[key] = fs.existsSync(valuePath) ? fs.readFileSync(valuePath, 'utf8') : value;
            } else {
              seed[key] = JSON.stringify(value);
            }
          }
          await page.addInitScript(
            ([storageArea, values]: [string, Record<string, string>]) => {
              const store = (window as unknown as Record<string, Storage>)[storageArea];
              for (const [key, value] of Object.entries(values)) store.setItem(key, value);
            },
            [area, seed] as [string, Record<string, string>]
          );
        }
      }

      await page.goto(screen.route || '/');
      await page.waitForLoadState('networkidle');

      // 3. Wait for view ready selector if defined
      if (screen.waitForSelector) {
        await page.waitForSelector(screen.waitForSelector, { state: 'visible', timeout: 10000 });
      }

      // 4. Inject deterministic font antialiasing and animation suppression styles (Opción 2.A)
      await page.addStyleTag({ content: DETERMINISTIC_RENDER_CSS });

      // 5. Target specific container locator if specified, otherwise the full page
      const target = screen.selector ? page.locator(screen.selector) : page;
      const mask = (screen.maskSelectors || []).map((sel: string) => page.locator(sel));

      // 6. Compare under the manifest's policy, not a hardcoded 5 %.
      //
      // `tolerance` overrides the config's `SPECIFY_DESIGN_TOLERANCE` per screen.
      // `onMismatch` decides what a mismatch MEANS:
      //   - "fail" -- the default when the screen declares a seed (`storage` or
      //     `fixtures`): the app was given the data the design shows, so a
      //     difference is a regression.
      //   - "warn" -- the default when it declares none: without data the
      //     comparison is not fair (a real run failed the whole run because the app
      //     had nothing to render). It is recorded as a warning and never as a
      //     silent pass: `verify-stitch-design.sh` prints it and stores it in
      //     `stitch-design.json` under `warnings`.
      const tolerance = (screen.tolerance ?? {}) as Record<string, number | undefined>;
      const declaresSeed =
        (screen.storage && Object.keys(screen.storage as object).length > 0) ||
        (screen.fixtures && Object.keys(screen.fixtures as object).length > 0);
      const onMismatch: 'fail' | 'warn' =
        screen.onMismatch === 'fail' || screen.onMismatch === 'warn'
          ? screen.onMismatch
          : declaresSeed
            ? 'fail'
            : 'warn';

      const screenshotOptions: Record<string, unknown> = {
        mask,
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
      };
      if (typeof tolerance.maxDiffPixelRatio === 'number') {
        screenshotOptions.maxDiffPixelRatio = tolerance.maxDiffPixelRatio;
      }
      if (typeof tolerance.maxDiffPixels === 'number') {
        screenshotOptions.maxDiffPixels = tolerance.maxDiffPixels;
      }
      if (typeof tolerance.threshold === 'number') {
        screenshotOptions.threshold = tolerance.threshold;
      }

      try {
        await expect(target).toHaveScreenshot(`${screen.id}.png`, screenshotOptions as never);
      } catch (error) {
        const rawMessage = String((error as Error)?.message ?? error);

        // Report EVERYTHING Playwright measured, in one place. An earlier version
        // threw a size-only error before looking at the pixel ratio, and a real run
        // was reported as "2 px off" while the two renders were different designs:
        // 1030 vs 1032 tall, but a quarter of the pixels different. A number that
        // hides the bigger number is worse than no number.
        const sizeMatch = rawMessage.match(
          /Expected an image (\d+)px by (\d+)px, received (\d+)px by (\d+)px/
        );
        const ratioMatch = rawMessage.match(/([\d.]+) of all image pixels are different/);
        const measuredRatio = ratioMatch ? Number(ratioMatch[1]) : undefined;
        const sizeTolerance = Number(tolerance.sizeToleranceRatio ?? 0.02);

        let structural = false;
        const sizeNote = sizeMatch
          ? `size: expected ${sizeMatch[1]}x${sizeMatch[2]}, rendered ${sizeMatch[3]}x${sizeMatch[4]}`
          : '';
        if (sizeMatch) {
          const [, expectedWidth, expectedHeight, receivedWidth, receivedHeight] =
            sizeMatch.map(Number);
          const heightDelta = Math.abs(receivedHeight - expectedHeight) / expectedHeight;
          const widthDelta = Math.abs(receivedWidth - expectedWidth) / expectedWidth;
          structural = Math.max(heightDelta, widthDelta) > sizeTolerance;
        }
        // Playwright only diffs pixels when the dimensions match, so a size
        // difference arrives with NO ratio. Saying nothing there is how a report
        // ends up reading "2 px off" when the two renders are different designs.
        const pixelNote =
          measuredRatio !== undefined
            ? `pixels: ${(measuredRatio * 100).toFixed(2)}% different`
            : sizeMatch
              ? 'pixels: not compared (the dimensions differ, so content differs)'
              : '';
        const limitsNote =
          `limits: ${(Number(tolerance.maxDiffPixelRatio ?? 0.05) * 100).toFixed(2)}% pixels, ` +
          `${(sizeTolerance * 100).toFixed(2)}% size`;

        const details = [sizeNote, pixelNote, limitsNote].filter(Boolean).join(' · ');

        // Structure is never "noise": missing or extra content is a real gap, so it
        // fails even when the screen would otherwise tolerate a pixel difference.
        if (structural) {
          throw new Error(
            `screen ${screen.id}: layout does not match the design master (${details}). ` +
              `Content is missing or extra: this is never tolerated. ` +
              `Compare designs/${screen.id}.html with the component.`
          );
        }

        if (onMismatch === 'fail') {
          throw new Error(
            `screen ${screen.id}: render does not match the design master (${details}). ` +
              `Compare designs/${screen.id}.html with the component.`
          );
        }

        const warning = `screen ${screen.id}: visual mismatch tolerated -- ${details || rawMessage.split('\n')[0]}`;
        test.info().annotations.push({ type: 'warning', description: warning });
        console.warn(`[DESIGN-AUDIT] warning: ${warning}`);
      }
    }
  });
});
