import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { reconcile } from '../scripts/reconcile-package-manifest.mjs';
import { removeDir } from './helpers/fs';

const root = path.resolve(__dirname, '..');
const reconciler = path.join(root, 'scripts/reconcile-package-manifest.mjs');
const template = JSON.parse(
  fs.readFileSync(path.join(root, 'templates/package.json.tmpl'), 'utf8')
);

const emptyManifest = () => ({ name: 'fixture', scripts: {} });

interface ReconcileResult {
  changed: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  manifest: any;
  notes: string[];
}

function reconcileWith(
  manifest: Record<string, unknown>,
  options: Record<string, unknown> = {}
): ReconcileResult {
  return reconcile(JSON.parse(JSON.stringify(manifest)), { template, ...options }) as ReconcileResult;
}

describe('reconcile-package-manifest (pure)', () => {
  it('adds the baseline scripts plus the vp engine', () => {
    const { changed, manifest, notes } = reconcileWith(emptyManifest(), {
      profile: 'react',
      framework: 'vite',
    });

    expect(changed).toBe(true);
    expect(manifest.scripts.dev).toBe('vp dev');
    expect(manifest.scripts.build).toBe('vp build');
    expect(manifest.scripts.test).toBe('vp test');
    expect(manifest.scripts['check-quality']).toContain('check-quality-gate.sh');
    expect(manifest.scripts['verify-design']).toContain('verify-stitch-design.sh');
    expect(manifest.devDependencies['vite-plus']).toBe(template.devDependencies['vite-plus']);
    expect(notes.join('\n')).toContain('vite-plus');
  });

  it('never swaps the build toolchain of an existing script', () => {
    // Regression: a capitalised `--has-ui=False` selected the React branch, which
    // rewrote a headless `build` to `vp build`. Nothing executes `vp build` in a
    // project without index.html until a gate does, and then the whole run dies on
    // `Cannot resolve entry module index.html`. Ownership alone is not proof: both
    // families are listed in BUNDLE_DEFAULT_SCRIPTS.build.
    const { manifest, notes } = reconcileWith(
      {
        name: 'headless-api',
        scripts: { build: 'vp pack src/main.ts', dev: 'vp dev' },
        devDependencies: { tsx: '^4.23.15' },
      },
      { profile: 'react', framework: 'vite' }
    );

    expect(manifest.scripts.build).toBe('vp pack src/main.ts');
    expect(notes.join('\n')).toContain('headless toolchain kept over vite');
  });

  it('leaves a project-authored build script alone even on a cross-family profile', () => {
    const { manifest } = reconcileWith(
      {
        name: 'headless-api',
        scripts: { build: 'tsc -p tsconfig.build.json', dev: 'vp dev' },
        devDependencies: { tsx: '^4.23.15' },
      },
      { profile: 'react', framework: 'vite' }
    );

    expect(manifest.scripts.build).toBe('tsc -p tsconfig.build.json');
  });

  it('still corrects the build script inside its own toolchain family', () => {
    const { manifest } = reconcileWith(
      { name: 'headless-api', scripts: { build: 'vp pack', dev: 'vp dev' } },
      { profile: 'api', framework: 'vite' }
    );

    expect(manifest.scripts.build).toBe('vp pack src/main.ts');
  });

  it('ships Testing Library only where React components exist', () => {
    // The workflow's UI specs demand "Vitest and Testing Library" for user
    // interactions, and nothing installed it: agents hand-rolled
    // `createRoot` + `dispatchEvent` tests, and writing `input.value` directly
    // bypasses React's value tracker, so `onChange` never fires and a filled-in
    // form looks empty to the submit handler (a real failing test in a real run).
    const react = reconcileWith({ name: 'spa', scripts: {} }, { profile: 'react', framework: 'vite' });
    expect(react.manifest.devDependencies['@testing-library/react']).toBe(
      template.devDependencies['@testing-library/react']
    );
    expect(react.manifest.devDependencies['@testing-library/user-event']).toBe(
      template.devDependencies['@testing-library/user-event']
    );

    const api = reconcileWith({ name: 'api', scripts: {} }, { profile: 'api', framework: 'vite' });
    expect(api.manifest.devDependencies['@testing-library/react']).toBeUndefined();

    const apiSeed = reconcileWith(
      {
        name: 'api',
        scripts: {},
        devDependencies: { '@testing-library/react': '^16.3.3' },
      },
      { profile: 'api', framework: 'vite', seed: true }
    );
    expect(apiSeed.manifest.devDependencies['@testing-library/react']).toBeUndefined();
  });

  it('declares the Node types the Node-side configs and specs need', () => {
    // `playwright.design.config.ts`, `tests/design/design-audit.spec.ts` and the
    // Vite config itself read process.env. With typeCheck on and no Node types,
    // each reports TS2591 and the quality gate fails on the tooling it just
    // materialized — which the agent is forbidden to edit.
    const { manifest } = reconcileWith(emptyManifest(), { profile: 'react', framework: 'vite' });
    expect(manifest.devDependencies['@types/node']).toBe(template.devDependencies['@types/node']);
  });

  it('gives an API profile a Node runtime only when the feature serves HTTP', () => {
    const { manifest } = reconcileWith(emptyManifest(), {
      profile: 'api',
      framework: 'vite',
      runtimeKind: 'http',
    });

    expect(manifest.scripts['dev:api']).toBe('tsx watch src/main.ts');
    expect(manifest.scripts.dev).toBe('npm run dev:api');
    expect(manifest.scripts.build).toBe('vp pack src/main.ts');
    expect(manifest.devDependencies.tsx).toBeDefined();
    // The agnostic config imports neither plugin.
    expect(manifest.devDependencies['@vitejs/plugin-react']).toBeUndefined();
    expect(manifest.scripts['verify-design']).toBeUndefined();
  });

  it('gives a headless API feature no dev script and no runtime dependency', () => {
    // `--profile=api` says the PROJECT has no UI. It does not say the feature
    // serves HTTP: a domain library declares {"kind":"none"} and has no process
    // to start. `dev: vp dev` here boots the Vite dev server inside a project with
    // no Vite app and answers 404 on `/`, which is the trap this pins down.
    const { manifest, notes } = reconcileWith(
      { name: 'fixture', scripts: { dev: 'vp dev', 'dev:api': 'tsx watch src/main.ts' }, devDependencies: { tsx: '^4.23.15' } },
      { profile: 'api', framework: 'vite', runtimeKind: 'none' }
    );

    expect(manifest.scripts.dev).toBeUndefined();
    expect(manifest.scripts['dev:api']).toBeUndefined();
    expect(manifest.devDependencies.tsx).toBeUndefined();
    // `build` is still written: a gate executes it, so a wrong value fails loudly.
    expect(manifest.scripts.build).toBe('vp pack src/main.ts');
    expect(notes.join('\n')).toContain('kind=none');
  });

  it('writes no dev script before runtime.json exists, because nothing declares a runtime', () => {
    const { manifest } = reconcileWith(emptyManifest(), { profile: 'api', framework: 'vite' });

    expect(manifest.scripts.dev).toBeUndefined();
    expect(manifest.scripts['dev:api']).toBeUndefined();
    expect(manifest.devDependencies.tsx).toBeUndefined();
  });

  it('removes the template dev script of a seed that declares no runtime', () => {
    const { manifest, notes } = reconcileWith(template as unknown as Record<string, unknown>, {
      profile: 'api',
      framework: 'vite',
      designScript: false,
      seed: true,
    });

    expect(manifest.scripts.dev).toBeUndefined();
    expect(notes.join('\n')).toContain('no runtime.json yet');
  });

  it('keeps an HTTP runtime when another feature is headless', () => {
    // `http` wins over `none`: removing a script a sibling slice needs is worse
    // than keeping one that is momentarily unused.
    const { manifest } = reconcileWith(
      { name: 'fixture', scripts: {} },
      { profile: 'api', framework: 'vite', runtimeKind: 'http' }
    );

    expect(manifest.scripts['dev:api']).toBe('tsx watch src/main.ts');
    expect(manifest.scripts.dev).toBe('npm run dev:api');
  });

  it('never deletes a dev script a human wrote, even on a headless feature', () => {
    const { manifest } = reconcileWith(
      { name: 'fixture', scripts: { dev: 'nodemon ./tools/server.ts' } },
      { profile: 'api', framework: 'vite', runtimeKind: 'none' }
    );

    expect(manifest.scripts.dev).toBe('nodemon ./tools/server.ts');
  });

  it('gives every supported framework its own dev and build command', () => {
    const expected: Record<string, [string, string]> = {
      next: ['next dev', 'next build'],
      nuxt: ['nuxt dev', 'nuxt build'],
      astro: ['astro dev', 'astro build'],
      remix: ['remix vite:dev', 'remix vite:build'],
      sveltekit: ['vite dev', 'vite build'],
    };

    for (const [framework, [dev, build]] of Object.entries(expected)) {
      const { manifest } = reconcileWith(emptyManifest(), { profile: 'fullstack', framework });
      expect(manifest.scripts.dev, framework).toBe(dev);
      expect(manifest.scripts.build, framework).toBe(build);
      // Vitest through vp is framework-agnostic.
      expect(manifest.scripts.test, framework).toBe('vp test');
    }
  });

  it('never overwrites a script the project already declares', () => {
    const { manifest } = reconcileWith(
      { name: 'fixture', scripts: { dev: 'custom dev', build: 'custom build', test: 'vitest run' } },
      { profile: 'react', framework: 'vite' }
    );

    expect(manifest.scripts.dev).toBe('custom dev');
    expect(manifest.scripts.build).toBe('custom build');
    expect(manifest.scripts.test).toBe('vitest run');
    // ...but the declared runner must exist, pinned to the bundled version.
    expect(manifest.devDependencies.vitest).toBe(template.overrides.vitest);
  });

  it('rewrites a plain vite range into the core alias, in devDependencies', () => {
    const { manifest, notes } = reconcileWith(
      { name: 'fixture', scripts: {}, dependencies: { vite: '^6.2.0' } },
      { profile: 'react', framework: 'vite' }
    );

    // The section is dropped entirely rather than left as `"dependencies": {}`.
    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.devDependencies.vite).toBe(template.devDependencies.vite);
    expect(manifest.overrides.vite).toBe(template.overrides.vite);
    expect(manifest.overrides.vitest).toBe(template.overrides.vitest);
    expect(notes.join('\n')).toMatch(/~ vite \^6\.2\.0 -> npm:@voidzero-dev/);
  });

  describe('a project that moved ahead of the bundle pin', () => {
    const NEWER = 'npm:@voidzero-dev/vite-plus-core@99.0.1';
    const movedAhead = () => ({
      name: 'fixture',
      scripts: {},
      devDependencies: { vite: NEWER, 'vite-plus': '99.0.0' },
      overrides: { vite: NEWER },
    });

    it('keeps the newer core instead of silently reinstalling it backwards', () => {
      // Reinstalling the bundle used to move the project back to the template
      // pin with one line of noise. Same failure class as `vp check --fix`
      // rewriting .specify/** and `git add .specify` swallowing the working tree:
      // the tool overwrites the operator's decision and does not say so.
      const { manifest, notes } = reconcileWith(movedAhead(), {
        profile: 'react',
        framework: 'vite',
      });

      expect(manifest.devDependencies.vite).toBe(NEWER);
      expect(manifest.overrides.vite).toBe(NEWER);
      // `vite-plus` is only ever added when absent, never corrected.
      expect(manifest.devDependencies['vite-plus']).toBe('99.0.0');
      expect(notes.join('\n')).toContain('is newer than the bundle pin');
      // The note has to name the command that reads the matching core version,
      // because keeping the bump without moving `vite-plus` stops vp booting.
      expect(notes.join('\n')).toContain('vp toolchain vite-plus-core');
    });

    it('records no downgrade note for the vite pin', () => {
      // `changed` is true anyway (the baseline scripts and deps get added), so the
      // assertion that matters is that no `~ vite` rewrite was reported.
      const result = reconcileWith(movedAhead(), { profile: 'react', framework: 'vite' });
      expect(result.manifest.devDependencies.vite).toBe(NEWER);
      expect(result.notes.join('\n')).not.toMatch(/~ vite /);
    });

    it('pins it back only when the operator asks', () => {
      const { manifest, changed } = reconcileWith(movedAhead(), {
        profile: 'react',
        framework: 'vite',
        allowToolchainDowngrade: true,
      });

      expect(changed).toBe(true);
      expect(manifest.devDependencies.vite).toBe(template.devDependencies.vite);
      expect(manifest.overrides.vite).toBe(template.overrides.vite);
    });

    it('still aligns an override the operator left behind', () => {
      // A kept bump whose `overrides.vite` stayed on the old pin is exactly npm's
      // EOVERRIDE abort, so the override follows the kept version.
      const result = reconcileWith(
        {
          name: 'fixture',
          scripts: {},
          devDependencies: { vite: NEWER, 'vite-plus': '99.0.0' },
          overrides: { vite: template.overrides.vite },
        },
        { profile: 'react', framework: 'vite' }
      );

      expect(result.manifest.devDependencies.vite).toBe(NEWER);
      expect(result.manifest.overrides.vite).toBe(NEWER);
    });
  });

  it('only adds the React tooling to the react profile', () => {
    for (const profile of ['vanilla', 'api']) {
      const { manifest } = reconcileWith(emptyManifest(), { profile, framework: 'vite' });
      expect(manifest.devDependencies['@vitejs/plugin-react'], profile).toBeUndefined();
      expect(manifest.devDependencies['@shadcn/lint'], profile).toBeUndefined();
    }

    const { manifest } = reconcileWith(emptyManifest(), { profile: 'react', framework: 'vite' });
    expect(manifest.devDependencies['@vitejs/plugin-react']).toBe(
      template.devDependencies['@vitejs/plugin-react']
    );
  });

  it('seeds an api profile without any React surface', () => {
    const { manifest } = reconcileWith(template as unknown as Record<string, unknown>, {
      profile: 'api',
      framework: 'vite',
      designScript: false,
      seed: true,
    });

    // No runtime declared yet: the seed must not invent a server, and it must not
    // keep the template's `dev: vp dev`, which boots a Vite dev server that has
    // nothing to serve in a headless project.
    expect(manifest.scripts['dev:api']).toBeUndefined();
    expect(manifest.scripts.dev).toBeUndefined();
    expect(manifest.scripts.build).toBe('vp pack src/main.ts');
    // No visual gate on this profile, so neither the script nor its dependencies.
    expect(manifest.scripts['verify-design']).toBeUndefined();
    expect(manifest.devDependencies['@playwright/test']).toBeUndefined();
    expect(manifest.devDependencies['@axe-core/playwright']).toBeUndefined();
    // No React anywhere: the section disappears instead of becoming {}.
    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.devDependencies['@vitejs/plugin-react']).toBeUndefined();
    expect(manifest.devDependencies['@shadcn/lint']).toBeUndefined();
    expect(manifest.overrides['@vitejs/plugin-react']).toBeUndefined();
    expect(manifest.devDependencies.tsx).toBeUndefined();
  });

  it('seeds an API project whose feature serves HTTP with the Node runtime', () => {
    const { manifest } = reconcileWith(template as unknown as Record<string, unknown>, {
      profile: 'api',
      framework: 'vite',
      designScript: false,
      seed: true,
      runtimeKind: 'http',
    });

    expect(manifest.scripts['dev:api']).toBe('tsx watch src/main.ts');
    expect(manifest.scripts.dev).toBe('npm run dev:api');
    expect(manifest.devDependencies.tsx).toBeDefined();
  });

  it('detects the runtime kind from specs/<feature>/runtime.json', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-runtime-'));
    const manifestPath = path.join(tempDir, 'package.json');
    const featureDir = path.join(tempDir, 'specs/002-headless');
    fs.mkdirSync(featureDir, { recursive: true });
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ name: 'fixture', scripts: { dev: 'vp dev' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(featureDir, 'runtime.json'),
      JSON.stringify({ kind: 'none', reason: 'domain library' }),
      'utf8'
    );

    execFileSync(
      process.execPath,
      [reconciler, `--manifest=${manifestPath}`, '--profile=api', '--framework=vite'],
      { encoding: 'utf8' }
    );

    const written = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(written.scripts.dev).toBeUndefined();
    expect(written.scripts['dev:api']).toBeUndefined();
  });

  it('seeds a vanilla profile without React but keeps the visual gate', () => {
    const { manifest } = reconcileWith(template as unknown as Record<string, unknown>, {
      profile: 'vanilla',
      framework: 'vite',
      seed: true,
    });

    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.devDependencies['@vitejs/plugin-react']).toBeUndefined();
    // A vanilla web project is a Vite app: the built-ins are correct here.
    expect(manifest.scripts.dev).toBe('vp dev');
    expect(manifest.scripts.build).toBe('vp build');
    // It does have a UI, so the visual gate and its tooling stay.
    expect(manifest.scripts['verify-design']).toBeDefined();
    expect(manifest.devDependencies['@playwright/test']).toBeDefined();
  });

  it('leaves a react seed untouched', () => {
    const { changed } = reconcileWith(template as unknown as Record<string, unknown>, {
      profile: 'react',
      framework: 'vite',
      seed: true,
    });

    expect(changed).toBe(false);
  });

  it('retargets a bundle default when the project turns out to be another framework', () => {
    // The React seed installed before the agent scaffolded Next.js: `dev: vp dev`
    // was written by the bundle, so it is not a human decision and must follow
    // the framework. `vp dev` would always start the Vite dev server.
    const { manifest, notes } = reconcileWith(
      { name: 'fixture', scripts: { dev: 'vp dev', build: 'vp build' }, dependencies: { next: '^16' } },
      { profile: '', framework: 'next' }
    );

    expect(manifest.scripts.dev).toBe('next dev');
    expect(manifest.scripts.build).toBe('next build');
    expect(notes.join('\n')).toContain('bundle default, technology changed');
  });

  it('never retargets a script a human wrote', () => {
    const { manifest, notes } = reconcileWith(
      { name: 'fixture', scripts: { dev: 'custom dev --port 4000', build: 'make build' } },
      { profile: '', framework: 'next' }
    );

    expect(manifest.scripts.dev).toBe('custom dev --port 4000');
    expect(manifest.scripts.build).toBe('make build');
    expect(notes.join('\n')).not.toMatch(/~ script (dev|build)/);
  });

  it('is idempotent', () => {
    const first = reconcileWith(emptyManifest(), { profile: 'react', framework: 'vite' });
    const second = reconcile(first.manifest, { template, profile: 'react', framework: 'vite' });

    expect(second.changed).toBe(false);
    expect(second.manifest).toEqual(first.manifest);
  });
});

describe('reconcile-package-manifest (CLI)', () => {
  it('writes the manifest and reports every change on stdout', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-cli-'));
    const manifestPath = path.join(tempDir, 'package.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ name: 'fixture', scripts: {} }), 'utf8');

    const output = execFileSync(
      process.execPath,
      [reconciler, `--manifest=${manifestPath}`, '--profile=react', '--framework=vite'],
      { encoding: 'utf8' }
    );

    expect(output.split('\n')[0]).toBe('updated');
    const written = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(written.scripts.dev).toBe('vp dev');

    // Second run of the SAME invocation is a no-op: nothing to reconcile, nothing
    // written. Dropping `--profile` is a different invocation, not a re-run: with
    // no declared profile the tree decides, and this fixture has no index.html.
    const again = execFileSync(
      process.execPath,
      [reconciler, `--manifest=${manifestPath}`, '--profile=react', '--framework=vite'],
      { encoding: 'utf8' }
    );
    expect(again.trim()).toBe('unchanged');

    removeDir(tempDir);
  });

  it('does not invent a Vite UI for an undeclared profile in a headless project', () => {
    // The real shape: `bootstrap-project-env.sh --has-ui=true` passes
    // `--profile=` (has_ui describes the FEATURE, not the project), and the
    // reconciler read that as "this project is a Vite app": `dev: "vp dev"` plus
    // `@vitejs/plugin-react` landed in a headless API, twice, in real runs.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-headless-'));
    const manifestPath = path.join(tempDir, 'package.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ name: 'headless-api', scripts: { dev: 'vp dev' } }),
      'utf8'
    );
    fs.mkdirSync(path.join(tempDir, 'src/config'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'src/config/env.ts'), 'export const env = {};\n', 'utf8');

    execFileSync(
      process.execPath,
      [reconciler, `--manifest=${manifestPath}`, '--profile=', '--framework=vite'],
      { encoding: 'utf8' }
    );

    const written = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(written.scripts.dev).toBeUndefined();
    expect(written.devDependencies['@vitejs/plugin-react']).toBeUndefined();

    removeDir(tempDir);
  });

  it('keeps the dev script when the tree really has a Vite UI', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-ui-'));
    const manifestPath = path.join(tempDir, 'package.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ name: 'spa', scripts: {} }), 'utf8');
    fs.writeFileSync(path.join(tempDir, 'index.html'), '<div id="root"></div>', 'utf8');

    execFileSync(
      process.execPath,
      [reconciler, `--manifest=${manifestPath}`, `--profile=`, '--framework=vite'],
      { encoding: 'utf8' }
    );

    const written = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(written.scripts.dev).toBe('vp dev');

    removeDir(tempDir);
  });

  it('still runs when invoked through a symlinked path', () => {
    // `path.resolve` does not follow symlinks, so a naive "am I the entrypoint?"
    // guard silently no-ops (/tmp -> /private/tmp on macOS, symlinked checkouts).
    // The shell then sees empty output and skips reconciliation without a word.
    const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-real-'));
    const linkDir = path.join(os.tmpdir(), `reconcile-link-${process.pid}-${Date.now()}`);
    fs.copyFileSync(reconciler, path.join(realDir, 'reconcile-package-manifest.mjs'));
    fs.symlinkSync(realDir, linkDir, 'dir');

    try {
      const manifestPath = path.join(realDir, 'package.json');
      fs.writeFileSync(manifestPath, JSON.stringify({ name: 'fixture', scripts: {} }), 'utf8');

      const output = execFileSync(
        process.execPath,
        [
          path.join(linkDir, 'reconcile-package-manifest.mjs'),
          `--manifest=${manifestPath}`,
          '--profile=react',
        ],
        { encoding: 'utf8' }
      );

      expect(output.split('\n')[0]).toBe('updated');
    } finally {
      fs.unlinkSync(linkDir);
      removeDir(realDir);
    }
  });

  it('reports an unparseable manifest instead of exiting non-zero', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-invalid-'));
    const manifestPath = path.join(tempDir, 'package.json');
    fs.writeFileSync(manifestPath, '{ not json', 'utf8');

    const output = execFileSync(process.execPath, [reconciler, `--manifest=${manifestPath}`], {
      encoding: 'utf8',
    });

    // A broken manifest must not abort a workflow, but it must be visible.
    expect(output.trim()).toBe('invalid');
    expect(fs.readFileSync(manifestPath, 'utf8')).toBe('{ not json');

    removeDir(tempDir);
  });
});
