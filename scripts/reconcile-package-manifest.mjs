#!/usr/bin/env node
/**
 * reconcile-package-manifest — idempotent package.json reconciler.
 *
 * Reconciles an EXISTING manifest with what the bundle's quality gate needs:
 * the baseline scripts, and the toolchain packages those scripts actually
 * execute. It never overwrites a script the project already defines.
 *
 * Why this is a file and not a `node -e '...'` heredoc inside the shell scripts:
 * the embedded version was single-quoted bash, so a single apostrophe in a JS
 * comment broke the script at runtime, arguments were positional and invisible,
 * and none of the logic was unit-testable. It is the same rigour the gates ask
 * of application code.
 *
 * Rules encoded here (see README "Toolchain Pins"):
 *   - `vp dev` / `vp build` / `vp test` are built-ins that IGNORE package.json
 *     (https://viteplus.dev/guide/run), so a project whose bundler is a framework
 *     must get the framework command, and a Node service must get `vp pack`.
 *   - `devDependencies.vite` and `overrides.vite` must share the exact same spec
 *     or npm aborts with EOVERRIDE; a plain `vite` range installs a SECOND Vite.
 *   - `overrides.vitest` must be an exact pin, or a dependency pulls a different
 *     Vitest than the bundled runner and the internals split.
 *   - `dev`/`dev:api` are written only when `specs/<feature>/runtime.json`
 *     declares `kind:"http"`. `--profile=api` says the project has no UI, not that
 *     it serves HTTP: a domain library declares `kind:"none"` and gets neither
 *     script, because a `dev` that boots a server nobody can reach is worse than
 *     no `dev` at all.
 *
 * Every version comes from `templates/package.json.tmpl`, which stays the single
 * source of truth. Nothing here hardcodes a toolchain version.
 *
 * Usage:
 *   node reconcile-package-manifest.mjs \
 *     --manifest <path> --template <path> \
 *     --profile <react|vanilla|api|fullstack|""> \
 *     --framework <vite|next|nuxt|astro|remix|sveltekit> \
 *     --design-script <true|false> --playwright-deps <true|false> \
 *     [--runtime <specs/<feature>/runtime.json>]
 *
 * `--runtime` is only needed to override discovery: the default reads every
 * `specs/<feature>/runtime.json` under the manifest's directory.
 *
 * Stdout: `unchanged`, `invalid`, or `updated` followed by one line per change.
 * Exit code is always 0: a malformed manifest must not abort a workflow, it is
 * reported so a human can look.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV_BY_FRAMEWORK = {
  next: 'next dev',
  nuxt: 'nuxt dev',
  astro: 'astro dev',
  remix: 'remix vite:dev',
  sveltekit: 'vite dev',
  vite: 'vp dev',
};

const BUILD_BY_FRAMEWORK = {
  next: 'next build',
  nuxt: 'nuxt build',
  astro: 'astro build',
  remix: 'remix vite:build',
  sveltekit: 'vite build',
  vite: 'vp build',
};

// `vp pack` needs an explicit entry unless vite.config.ts declares a `pack`
// block; src/main.ts is the API profile's declared entrypoint (see AGENTS.api).
const API_DEV_ENTRY = 'tsx watch src/main.ts';
const API_BUILD = 'vp pack src/main.ts';

const DESIGN_SCRIPT = 'bash .specify/scripts/bash/verify-stitch-design.sh';
const QUALITY_SCRIPT = 'bash .specify/scripts/bash/check-quality-gate.sh';

/**
 * Values THIS bundle writes into package.json.
 *
 * A script still holding one of these has no human behind it: the installer or
 * the bootstrap put it there. It may therefore be corrected when the detected
 * technology changes (a React seed in a project that turned out to be Next.js
 * must not keep `dev: "vp dev"`, because that built-in always starts the Vite
 * dev server and ignores package.json). Any other value was typed by a person
 * and is never touched.
 */
const BUNDLE_DEFAULT_SCRIPTS = {
  dev: ['vp dev', 'npm run dev:api'],
  'dev:api': [API_DEV_ENTRY],
  build: ['vp build', 'vp pack', API_BUILD],
  test: ['vp test'],
  'check-quality': [QUALITY_SCRIPT],
  'verify-design': [DESIGN_SCRIPT],
};

// React surface of the starter template. Only pruned in seed mode, i.e. when the
// manifest is ours from top to bottom and the profile says it does not belong.
const REACT_SURFACE = {
  dependencies: ['react', 'react-dom', '@types/react', '@types/react-dom'],
  devDependencies: [
    '@vitejs/plugin-react',
    '@shadcn/lint',
    // React test tooling: a profile with no components has nobody to render.
    '@testing-library/react',
    '@testing-library/user-event',
  ],
};

const VISUAL_GATE_DEPS = ['@playwright/test', '@axe-core/playwright'];

/** Reads the pins from the shipped template. Missing file/keys degrade to empty. */
export function readTemplate(templatePath) {
  if (!templatePath) return {};
  try {
    return JSON.parse(fs.readFileSync(templatePath, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * `kind` of a feature's runtime contract, or '' when there is none.
 * See specs/<feature>/runtime.json ({"kind":"http"|"none"}).
 */
export function readRuntimeKind(contractPath) {
  try {
    const data = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
    return typeof data.kind === 'string' ? data.kind : '';
  } catch {
    return '';
  }
}

/**
 * Effective runtime kind for a PROJECT, read from `specs/<feature>/runtime.json`.
 *
 * `http` wins over `none`: a project with two features, one serving HTTP and one
 * headless, must keep its dev script. Removing something another slice needs is
 * worse than keeping something unused.
 *
 * Returns '' when no contract exists yet (a fresh seed, before the plan writes
 * one). That is deliberately not the same as `none`: "we do not know" and "we
 * know there is no process" lead to the same decision here, but only the second
 * one is a fact worth recording.
 */
/**
 * Does this project actually render a Vite UI?
 *
 * `index.html` is Vite's entry; JSX under `src/` is the React/Solid signal. A
 * dependency is NOT evidence: the bundle's own reconciler used to add
 * `@vitejs/plugin-react` to headless projects, which then made every guess based
 * on it self-fulfilling.
 *
 * Used only to corroborate an *undeclared* profile. An explicit `--profile=react`
 * is a human statement and always wins: a fresh React seed has no `index.html` yet
 * (the feature creates it), and stripping its `dev` script would break it.
 */
export function detectViteUi(projectRoot) {
  if (!projectRoot) return true;
  try {
    if (fs.existsSync(path.join(projectRoot, 'index.html'))) return true;
  } catch {
    /* unreadable root: fall through to the source scan */
  }

  const pending = [path.join(projectRoot, 'src')];
  let visited = 0;
  while (pending.length && visited < 2000) {
    const dir = pending.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'build', '.git'].includes(entry.name)) {
          pending.push(path.join(dir, entry.name));
        }
      } else if (/\.(tsx|jsx)$/.test(entry.name)) {
        return true;
      }
    }
  }
  return false;
}

export function detectRuntimeKind(projectRoot, explicitContract) {
  if (explicitContract) return readRuntimeKind(explicitContract);

  const specsDir = path.join(projectRoot, 'specs');
  let entries;
  try {
    entries = fs.readdirSync(specsDir, { withFileTypes: true });
  } catch {
    return '';
  }

  let sawNone = false;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const contract = path.join(specsDir, entry.name, 'runtime.json');
    if (!fs.existsSync(contract)) continue;
    const kind = readRuntimeKind(contract);
    if (kind === 'http') return 'http';
    if (kind === 'none') sawNone = true;
  }
  return sawNone ? 'none' : '';
}

/**
 * Pure reconciler. Mutates and returns a deep-ish copy of `pkg`.
 * @returns {{ changed: boolean, manifest: object, notes: string[] }}
 */
const CORE_ALIAS_PREFIX = 'npm:@voidzero-dev/vite-plus-core@';

/** The core version inside the alias spec, or null when the spec is not that form. */
function coreVersionOf(spec) {
  if (typeof spec !== 'string' || !spec.startsWith(CORE_ALIAS_PREFIX)) return null;
  const version = spec.slice(CORE_ALIAS_PREFIX.length);
  return /^\d+\.\d+\.\d+$/.test(version) ? version : null;
}

/**
 * Numeric `a.b.c` comparison; > 0 when `a` is newer. The core version encodes the
 * bundled Vite version as `major.minor.(patch * 1000 + counter)`, so a plain
 * segment-wise numeric compare is the right ordering.
 */
function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

export function reconcile(pkg, options = {}) {
  const {
    profile = '',
    framework = 'vite',
    template = {},
    // Mirrors install.sh: only the api profile has no visual design gate. The
    // bootstrap passes this explicitly because it keys off has_ui instead.
    designScript = profile !== 'api',
    playwrightDeps = false,
    // Seed mode: the manifest was just copied from the template, so the whole
    // file is bundle-owned and may be corrected (scripts AND dependencies).
    seed = false,
    // A newer core is not an error to correct. See the aliasing block below.
    allowToolchainDowngrade = false,
    // How the FEATURE runs, from specs/<feature>/runtime.json: 'http' | 'none' | ''
    // ('' = no contract yet). Distinct from `profile`, which describes the project.
    runtimeKind = '',
    // The manifest's directory, so an undeclared profile can be corroborated by
    // the tree (`index.html`, JSX under src/). Optional: pure callers and tests
    // pass no root and keep the flag-only behaviour.
    projectRoot = '',
  } = options;

  const tplDev = template.devDependencies || {};
  const tplOverrides = template.overrides || {};

  const vitePlusVersion = tplDev['vite-plus'] || '';
  const viteAlias = tplDev.vite || '';
  const vitestPin = tplOverrides.vitest || '';
  const pluginReactVersion = tplDev['@vitejs/plugin-react'] || '';
  const shadcnLintVersion = tplDev['@shadcn/lint'] || '';
  const typescriptVersion = tplDev.typescript || '';
  const tsxVersion = tplDev.tsx || '^4.23.15';
  const playwrightVersion = tplDev['@playwright/test'] || '^1.65.1';
  const axeVersion = tplDev['@axe-core/playwright'] || '^4.14.0';
  const typesNodeVersion = tplDev['@types/node'] || '^26.6.11';
  const jsdomVersion = tplDev.jsdom || '^31.0.1';
  const testingLibraryVersion = tplDev['@testing-library/react'] || '^16.3.3';
  const userEventVersion = tplDev['@testing-library/user-event'] || '^14.6.13';

  const next = structuredClone(pkg);
  next.scripts = next.scripts || {};
  next.devDependencies = next.devDependencies || {};

  const notes = [];
  let changed = false;

  const ensureDev = (name, version, reason) => {
    if (!version || next.devDependencies[name]) return;
    next.devDependencies[name] = version;
    notes.push(`+ ${name}@${version}${reason ? ` (${reason})` : ''}`);
    changed = true;
  };

  // ---------------------------------------------------------------------------
  // 1. Scripts. The framework runtime owns dev/build; vp built-ins cannot.
  // ---------------------------------------------------------------------------
  const scriptOrigin = seed ? 'bundle seed' : 'bundle default, technology changed';

  /**
   * The build toolchain a `build` script belongs to. `vp build` is the Vite
   * bundler (it needs an `index.html`); `vp pack` and `tsc` are headless
   * compilers. Two families, one script name, so "is it a bundle default?" is
   * not enough evidence that this profile may rewrite it.
   */
  const buildFamily = (value) => {
    const script = String(value || '').trim();
    if (/^vp\s+build\b/.test(script) || /^vite\s+build\b/.test(script)) return 'vite';
    if (/^vp\s+pack\b/.test(script) || /^tsc\b/.test(script)) return 'headless';
    return 'other';
  };

  const setScript = (name, target) => {
    const current = next.scripts[name];

    if (current === target) return;

    if (current === undefined) {
      next.scripts[name] = target;
      notes.push(`+ script ${name} = ${target}`);
      changed = true;
      return;
    }

    // A value a human typed is their decision, even if we disagree with it.
    const ownedByBundle = (BUNDLE_DEFAULT_SCRIPTS[name] || []).includes(current);
    if (!seed && !ownedByBundle) return;

    // `build` is the script the whole gate chain executes, so swapping its
    // toolchain is how a project ends up failing on an entrypoint it never had.
    // `BUNDLE_DEFAULT_SCRIPTS.build` lists both families, so a cross-family
    // rewrite is indistinguishable from an overwrite of a correct script. Refs:
    // a headless API whose `build` was moved to `vp build` (the run died on
    // `Cannot resolve entry module index.html`) and `tsc -p tsconfig.build.json`
    // replaced by the template's `vp pack src/main.ts`, which points at a file
    // nobody creates. Same-family corrections still apply.
    if (!seed) {
      const currentFamily = buildFamily(current);
      const targetFamily = buildFamily(target);
      if (currentFamily !== 'other' && targetFamily !== 'other' && currentFamily !== targetFamily) {
        notes.push(`! script ${name} kept "${current}" (${currentFamily} toolchain kept over ${targetFamily})`);
        return;
      }
    }

    next.scripts[name] = target;
    notes.push(`~ script ${name} "${current}" -> "${target}" (${scriptOrigin})`);
    changed = true;
  };

  /**
   * Deletes a script only when the bundle wrote its current value. A value a
   * human typed is their decision, even when it is wrong.
   */
  const removeScript = (name, reason) => {
    const current = next.scripts[name];
    if (current === undefined) return;
    if (!seed && !(BUNDLE_DEFAULT_SCRIPTS[name] || []).includes(current)) return;
    delete next.scripts[name];
    notes.push(`- script ${name} "${current}" (${reason})`);
    changed = true;
  };

  // `--profile=api` is a statement about the PROJECT (it has no UI), NOT about the
  // FEATURE. A headless api project that ships a domain library declares
  // {"kind":"none"} and has no process to start. Writing `dev: "npm run dev:api"`
  // + `dev:api: "tsx watch src/main.ts"` for it produced a script pointing at a
  // file nobody creates (audited defect, and re-running this reconciler kept
  // recreating it), and the "fix" left `dev: "vp dev"` behind: that boots the
  // Vite dev server inside a project with no Vite app, so it answers 404 on `/`
  // and `/index.html` and nothing ever fails.
  //
  // Rule: only a DECLARED HTTP runtime earns a dev script. `unknown` (no contract
  // yet) gets none either: a fresh seed has no evidence of an entrypoint and must
  // not invent one. The bootstrap that runs after the plan wrote runtime.json adds
  // it back when the feature really serves HTTP.
  const apiRuntime = profile === 'api' ? runtimeKind || 'unknown' : 'http';

  // An explicit UI profile is a statement about the project and wins. An ABSENT
  // one (what `bootstrap-project-env.sh --has-ui=true` produces, because has_ui
  // describes the FEATURE) must be corroborated by the tree, or a headless API
  // ends up with `dev: "vp dev"` and `@vitejs/plugin-react` — measured twice in
  // real runs, and the reason a `completed` run shipped a dev server that 404s.
  const declaredUi = profile === 'react' || profile === 'vanilla' || profile === 'fullstack';
  // Every non-Vite framework this bundle knows (Next, Nuxt, Astro, Remix,
  // SvelteKit) renders a UI by definition, so its own dev server is correct even
  // without an index.html.
  const hasUiProject =
    declaredUi || framework !== 'vite' || (profile === '' && detectViteUi(projectRoot));

  if (apiRuntime === 'http') {
    if (profile === 'api') {
      setScript('dev:api', API_DEV_ENTRY);
      setScript('dev', 'npm run dev:api');
    } else if (hasUiProject) {
      setScript('dev', DEV_BY_FRAMEWORK[framework] || 'vp dev');
    } else {
      const why = 'no index.html and no JSX under src/: a dev server would serve nothing';
      removeScript('dev', why);
      removeScript('dev:api', why);
    }
  } else {
    const why =
      apiRuntime === 'none'
        ? 'runtime.json kind=none: the feature starts no process'
        : 'no runtime.json yet: no declared entrypoint';
    removeScript('dev:api', why);
    removeScript('dev', why);
  }

  // `build` is NOT held to the runtime kind on purpose, and the asymmetry is the
  // lesson: the quality and bundle gates execute `build`, so an entrypoint that
  // does not exist fails loudly and the agent fixes it. Nothing executes `dev`, so
  // a wrong `dev` is invisible — hence the gate in check-dev-entrypoint.sh.
  setScript(
    'build',
    profile === 'api' ? API_BUILD : BUILD_BY_FRAMEWORK[framework] || 'vp build'
  );
  setScript('test', 'vp test');
  setScript('check-quality', QUALITY_SCRIPT);

  if (designScript) {
    setScript('verify-design', DESIGN_SCRIPT);
  } else if (seed && (BUNDLE_DEFAULT_SCRIPTS['verify-design'] || []).includes(next.scripts['verify-design'])) {
    // The profile has no visual gate, so shipping the script that runs it would
    // only advertise a gate that is not part of this project.
    delete next.scripts['verify-design'];
    notes.push('- script verify-design (no visual gate on this profile)');
    changed = true;
  }

  // ---------------------------------------------------------------------------
  // 2. Dependencies the scripts above actually execute.
  // ---------------------------------------------------------------------------
  const removeDep = (section, name, reason) => {
    if (!next[section] || next[section][name] === undefined) return;
    delete next[section][name];
    notes.push(`- ${section}.${name}${reason ? ` (${reason})` : ''}`);
    changed = true;
  };

  if (seed && profile !== 'react') {
    // Starting from scratch with `--profile=api` must not leave React in the
    // manifest: nothing in an API service renders components.
    for (const name of REACT_SURFACE.dependencies) removeDep('dependencies', name, `${profile || 'non-react'} seed`);
    for (const name of REACT_SURFACE.devDependencies)
      removeDep('devDependencies', name, `${profile || 'non-react'} seed`);
    if (next.overrides && next.overrides['@vitejs/plugin-react'] !== undefined) {
      delete next.overrides['@vitejs/plugin-react'];
      notes.push('- overrides[@vitejs/plugin-react] (no React plugin to align)');
      changed = true;
    }
  }

  if (seed && !designScript) {
    for (const name of VISUAL_GATE_DEPS) removeDep('devDependencies', name, 'no visual gate');
  }

  ensureDev('vite-plus', vitePlusVersion, 'vp CLI is the quality engine');
  ensureDev('typescript', typescriptVersion, 'vp check type-checks');

  if (profile === 'api' && apiRuntime === 'http') {
    ensureDev('tsx', tsxVersion, 'dev:api runtime');
  } else if (profile === 'api' && apiRuntime === 'none') {
    // A declared headless feature has no runner. Drop tsx unless a script this
    // project owns actually invokes it (a human may use it for their own tooling).
    const tsxInUse = Object.values(next.scripts).some((value) => /(^|\s)tsx(\s|$)/.test(String(value)));
    if (!tsxInUse) removeDep('devDependencies', 'tsx', 'no script invokes it (headless feature)');
  } else if (framework === 'vite' && (profile === 'react' || (profile === '' && hasUiProject))) {
    // Only the React config imports these; the vanilla and agnostic ones do not.
    // `hasUiProject` keeps an undeclared profile from pulling React into a
    // headless project just because `has_ui` was true for one feature.
    ensureDev('@vitejs/plugin-react', pluginReactVersion, 'vite.config.ts imports it');
    ensureDev('@shadcn/lint', shadcnLintVersion, 'vite.config.ts lint plugin');
  }

  // A project whose test script is plain `vitest run` owns that runner, so the
  // runner has to exist. Keep it on the exact version vp bundles.
  const testScript = String(next.scripts.test || '');
  if (vitestPin && /(^|[^a-z])vitest([^a-z]|$)/i.test(testScript)) {
    ensureDev('vitest', vitestPin, 'declared test script uses it');
  }

  if (playwrightDeps) {
    ensureDev('@playwright/test', playwrightVersion, 'visual audit gate');
    ensureDev('@axe-core/playwright', axeVersion, 'accessibility audit');
  }

  // `playwright.design.config.ts`, `tests/design/design-audit.spec.ts` and the
  // project's own Vite config run on the Node side and read `process.env`. With
  // `lint.options.typeCheck` on and no Node types, every one of them reports
  // TS2591 ("Cannot find name 'process'") — the gate then fails on the tooling it
  // just materialized, which the agent is forbidden to fix.
  ensureDev('@types/node', typesNodeVersion, 'process.env in Node-side configs and specs');

  // The react and vanilla templates ship a vitest `test` block with
  // `environment: 'jsdom'`; without the environment package every component test
  // dies on `document is not defined` before it asserts anything.
  if (profile === 'react' || profile === 'vanilla') {
    ensureDev('jsdom', jsdomVersion, 'vitest jsdom environment for component tests');
  }

  // The workflow's UI specs demand "Vitest and Testing Library" for user
  // interactions, but nothing installed it: agents fell back to hand-rolled
  // `createRoot` + `dispatchEvent` tests, and those silently don't work — writing
  // `input.value` directly bypasses React's value tracker, so `onChange` never
  // fires and a form the user filled in looks empty to the submit handler. Ship
  // the tool the contract asks for.
  if (profile === 'react') {
    ensureDev('@testing-library/react', testingLibraryVersion, 'component interaction tests');
    ensureDev('@testing-library/user-event', userEventVersion, 'typed user interactions in tests');
  }

  // ---------------------------------------------------------------------------
  // 3. Vite+ aliasing. A plain `vite` next to `vite-plus` installs a second Vite
  //    and vp refuses to boot.
  // ---------------------------------------------------------------------------
  // The alias both `devDependencies.vite` and `overrides.vite` are held to. It is
  // the bundle pin unless the project has deliberately moved ahead of it.
  let effectiveAlias = viteAlias;

  if (viteAlias) {
    next.dependencies = next.dependencies || {};
    const declared = next.devDependencies.vite || next.dependencies.vite || '';
    const declaredVersion = coreVersionOf(declared);
    const targetVersion = coreVersionOf(viteAlias);
    const isNewer =
      Boolean(declaredVersion && targetVersion) &&
      compareVersions(declaredVersion, targetVersion) > 0;

    if (isNewer && !allowToolchainDowngrade) {
      // A NEWER core is not a mistake to correct. Reinstalling the bundle used to
      // silently move the project backwards, which is the same "the tool
      // overwrites your tree and says nothing" failure this bundle already fixed
      // for `vp check --fix` and `git add .specify`. Keeping the version is only
      // half the story though: `vite-plus` and the core must agree or `vp` will
      // not boot, so the note names the command that reads the match.
      effectiveAlias = declared;
      notes.push(
        `! vite ${declaredVersion} is newer than the bundle pin ${targetVersion}; kept it. ` +
          'Run `vp toolchain vite-plus-core` and align `vite-plus` with the result, ' +
          'or pass --allow-toolchain-downgrade to pin it back.'
      );
    } else if (!declared) {
      next.devDependencies.vite = viteAlias;
      notes.push(`+ vite -> ${viteAlias}`);
      changed = true;
    } else if (declared !== viteAlias) {
      // Vite is a build tool, not a runtime dependency: normalise the section as
      // well as the spec so npm's EOVERRIDE and peer rules both hold.
      if (next.dependencies.vite) delete next.dependencies.vite;
      next.devDependencies.vite = viteAlias;
      notes.push(`~ vite ${declared} -> ${viteAlias}`);
      changed = true;
    }
  }

  next.overrides = next.overrides || {};
  // Following `effectiveAlias`, not `viteAlias`: a kept bump whose override was
  // left behind is exactly npm's EOVERRIDE abort.
  if (effectiveAlias && next.overrides.vite !== effectiveAlias) {
    next.overrides.vite = effectiveAlias;
    notes.push(`~ overrides.vite -> ${effectiveAlias}`);
    changed = true;
  }
  if (vitestPin && !next.overrides.vitest) {
    next.overrides.vitest = vitestPin;
    notes.push(`+ overrides.vitest = ${vitestPin}`);
    changed = true;
  }

  // A pruned seed can leave shells behind (`"dependencies": {}`); drop them so
  // the generated manifest stays readable.
  for (const section of ['dependencies', 'devDependencies', 'overrides', 'scripts']) {
    if (next[section] && Object.keys(next[section]).length === 0) delete next[section];
  }

  return { changed, manifest: next, notes };
}

/**
 * Parse a boolean flag value.
 *
 * Templates and workflows render booleans by stringifying them, so the same
 * argument arrives as `false`, `False` or `0` depending on who built the command
 * line. Two of the four flags below used to fail OPEN (`!== 'false'`), which
 * meant a capitalised `False` silently enabled seed mode (rewriting every script
 * and dependency) or the visual design gate.
 */
function parseBool(value, fallback = true) {
  const text = String(value ?? '').trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  return fallback;
}

function parseArgs(argv) {
  const args = {
    playwrightDeps: false,
    profile: '',
    framework: 'vite',
    seed: false,
    allowToolchainDowngrade: false,
  };
  const VALUE_FLAGS = new Set([
    '--manifest',
    '--template',
    '--profile',
    '--framework',
    '--design-script',
    '--playwright-deps',
    '--runtime',
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw.startsWith('--')) continue;

    // Accept both `--flag=value` (what the shell scripts pass) and
    // `--flag value`, so a caller can never be silently ignored.
    const separator = raw.indexOf('=');
    const flag = separator === -1 ? raw : raw.slice(0, separator);

    if (!VALUE_FLAGS.has(flag)) {
      // Boolean flag: never consumes the next argument, so `--seed --profile=api`
      // cannot swallow `--profile`.
      if (flag === '--seed')
        args.seed = separator === -1 ? true : parseBool(raw.slice(separator + 1));
      if (flag === '--allow-toolchain-downgrade')
        args.allowToolchainDowngrade = separator === -1 ? true : parseBool(raw.slice(separator + 1));
      continue;
    }

    const value = separator === -1 ? argv[i + 1] : raw.slice(separator + 1);
    if (separator === -1) i += 1;

    switch (flag) {
      case '--manifest':
        args.manifest = value;
        break;
      case '--template':
        args.templatePath = value;
        break;
      case '--profile':
        args.profile = value ?? '';
        break;
      case '--framework':
        args.framework = value || 'vite';
        break;
      case '--design-script':
        args.designScript = parseBool(value);
        break;
      case '--playwright-deps':
        // Absent/empty must stay false: the bootstrap passes the flag on every
        // run, and a missing visual gate is the honest default.
        args.playwrightDeps = parseBool(value, false);
        break;
      case '--runtime':
        // Explicit contract. The default is discovery under <manifest dir>/specs.
        args.runtime = value;
        break;
      default:
        break;
    }
  }

  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args.manifest) {
    process.stdout.write('invalid\n');
    return 0;
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
  } catch {
    // A malformed manifest is reported, never silently ignored, and never fatal.
    process.stdout.write('invalid\n');
    return 0;
  }

  const result = reconcile(pkg, {
    profile: args.profile,
    framework: args.framework,
    template: readTemplate(args.templatePath),
    designScript: args.designScript,
    playwrightDeps: args.playwrightDeps,
    seed: args.seed,
    allowToolchainDowngrade: args.allowToolchainDowngrade,
    // Discovery, not plumbing: every caller (install.sh, bootstrap-project-env.sh)
    // benefits without passing a flag, and the manifest's own directory is the
    // only place specs/ can live.
    projectRoot: path.dirname(path.resolve(args.manifest)),
    runtimeKind: detectRuntimeKind(path.dirname(path.resolve(args.manifest)), args.runtime),
  });

  if (!result.changed) {
    process.stdout.write('unchanged\n');
    return 0;
  }

  fs.writeFileSync(
    path.resolve(args.manifest),
    `${JSON.stringify(result.manifest, null, 2)}\n`,
    'utf8'
  );
  process.stdout.write(['updated', ...result.notes].join('\n') + '\n');
  return 0;
}

/**
 * Only run the CLI when executed directly, so tests can import `reconcile`.
 *
 * `path.resolve` is NOT enough: it does not follow symlinks, so invoking the
 * script through a symlinked directory (/tmp -> /private/tmp on macOS, or any
 * symlinked checkout) compared two different-looking paths, main() never ran,
 * and the shell saw empty output and skipped reconciliation SILENTLY. Compare
 * real paths on both sides.
 */
function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
