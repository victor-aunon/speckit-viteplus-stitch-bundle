import fs from 'node:fs';

import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright Configuration for Stitch Visual Design Audit.
 *
 * Vite+ built-ins vs scripts (https://viteplus.dev/guide/run): `vp dev` ALWAYS
 * starts the built-in Vite dev server, so it is the wrong launcher for a project
 * whose dev server is Next, Nuxt, Astro or Remix. `vp run dev` delegates to the
 * package.json script and falls back to the package manager.
 *
 * Port: PLAYWRIGHT_TEST_BASE_URL wins, then PLAYWRIGHT_PORT, then the app PORT
 * from the environment, and only then the Vite default 5173.
 */
/**
 * Where a project's own browser audits live.
 *
 * Deliberately NOT `tests/design/`: that directory is vendored tooling, protected
 * by check-blast-radius.sh so an agent cannot edit the audit that grades it. A
 * feature that needs an accessibility or behaviour audit of the REAL app writes it
 * here instead, in a second project that runs in the same Playwright invocation.
 *
 * Registered only when specs exist: Playwright fails a project that matches no
 * tests, and most features ship no extra browser audit.
 */
const A11Y_DIR = './tests/a11y';
const A11Y_SPECS = fs.existsSync(A11Y_DIR)
  ? fs.readdirSync(A11Y_DIR).filter((entry) => entry.endsWith('.spec.ts')).length
  : 0;

// The port is NOT universal: Vite serves 5173, Next serves 3000, Nuxt 3000, Astro
// 4321. Hardcoding 5173 made Playwright wait three minutes on a port where nothing
// listens, then fail the visual gate with "Timed out waiting ... from
// config.webServer" -- which reads like a design mismatch. A real Next run failed
// four times that way while the app was up and healthy on 3000.
const FRAMEWORK_DEV_PORT = (() => {
  // The declared dependency is the fact: a Next project needs no `next.config.*`
  // (a real one had none, and file sniffing therefore fell through to Vite's 5173).
  try {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    if (deps.next) return '3000';
    if (deps.nuxt) return '3000';
    if (deps.astro) return '4321';
  } catch {
    // No manifest or unreadable: fall through to the file heuristics.
  }
  const nextConfigs = ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs'];
  const nuxtConfigs = ['nuxt.config.js', 'nuxt.config.ts', 'nuxt.config.mjs'];
  const astroConfigs = ['astro.config.js', 'astro.config.mjs', 'astro.config.ts'];
  if (nextConfigs.some((file) => fs.existsSync(file))) return '3000';
  if (nuxtConfigs.some((file) => fs.existsSync(file))) return '3000';
  if (astroConfigs.some((file) => fs.existsSync(file))) return '4321';
  return '5173';
})();
const APP_PORT =
  process.env.PLAYWRIGHT_PORT || process.env.PORT || FRAMEWORK_DEV_PORT;
const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || `http://localhost:${APP_PORT}`;

export default defineConfig({
  testDir: './tests/design',
  snapshotPathTemplate: '{testDir}/__snapshots__/{testFilePath}/{arg}{ext}',
  /**
   * Never let the app's current render become the baseline. The golden is
   * DERIVED from designs/<screen-id>.html by render-design-goldens.mjs, which
   * runs before Playwright; without this, a missing golden would be written
   * from the implementation and the regression would be blessed.
   */
  updateSnapshots: 'none',
  expect: {
    toHaveScreenshot: {
      /**
       * Overridable so a project can calibrate from measured data instead of
       * inheriting 0.05 blindly:
       *   bash .specify/scripts/bash/verify-stitch-design.sh --calibrate
       */
      maxDiffPixelRatio: Number(process.env.SPECIFY_DESIGN_TOLERANCE ?? 0.05),
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'design-audit-desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    ...(A11Y_SPECS > 0
      ? [
          {
            name: 'project-a11y-desktop',
            testDir: A11Y_DIR,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 1440, height: 900 },
            },
          },
        ]
      : []),
  ],
  webServer: {
    // A cold dev server compiles on first request. `next dev` routinely needs more
    // than 30 s, and Playwright then fails the WHOLE visual gate with "Timed out
    // waiting 30000ms from config.webServer" -- which reads like a design mismatch
    // and is not one. A real Next run failed that way four times in a row while the
    // design was fine. Three minutes by default, overridable for slower machines.
    command: process.env.PLAYWRIGHT_DEV_COMMAND || 'vp run dev || npm run dev',
    url: BASE_URL,
    // Never adopt a server this gate did not start. Reusing one meant a leftover dev
    // server -- or an unrelated app -- was compared against the design master, and
    // the verdict was about the wrong application. `verify-stitch-design.sh` checks
    // the port is free first and tells you how to release it.
    reuseExistingServer: false,
    timeout: Number(process.env.PLAYWRIGHT_WEB_SERVER_TIMEOUT ?? 180000),
  },
});
