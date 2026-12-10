# Changelog

All notable changes to the `viteplus-stitch` Spec Kit bundle are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The installer resolves `bundle.version` from `bundle.yml` (`tests/manifest.test.ts`
keeps `bundle.yml`, `workflow.yml`, `package.json` and `package-lock.json` aligned).

## [3.0.2] - 2026-12-10

### Fixed

- **Full-stack Tailwind CSS entrypoint wiring & comma-separated `--src-dir` (`scripts/check-ghost-classes.mjs`).**
  `verifyTailwindWiring` now recognizes Next.js App Router (`app/layout.*`, `src/app/layout.*`), Pages Router (`pages/_app.*`, `src/pages/_app.*`), SvelteKit (`src/routes/+layout.svelte`), Astro (`src/layouts/*.{astro,tsx}`), and Nuxt (`nuxt.config.*`) entrypoints in addition to Vite SPA entries, eliminating false `STYLE WIRING VIOLATION` errors on Next.js + Tailwind v4 projects. `--src-dir` also parses comma-separated hybrid scopes (e.g. `--src-dir=src/features/pricing,app/pricing`) and defaults to existing `src/` / `app/` / `pages/` roots when omitted.
- **Comma-separated hybrid `--scope` & root `app/` consumer scanning (`scripts/check-contracts.mjs`).**
  Resolves multi-path `--scope` arrays across selector checks, orphan UI component scans (excluding Next.js route/shell entrypoints like `page`, `layout`, `loading`, `error`, `not-found`, `template`, `default`, `_app`, `_document`), Atomic Design scans, and `check-ghost-classes` delegation. Orphan consumer detection now scans `src/`, `app/`, `pages/`, `components/`, `hooks/`, and `lib/` so components under `src/features/<slice>/ui/` imported by root `app/<route>/page.tsx` are never falsely flagged as orphans.
- **Root `app/` & `pages/` parity in blast-radius and anti-tampering guards (`scripts/check-blast-radius.mjs`, `scripts/check-quality-gate.mjs`).**
  Scoped blast-radius enforcement now guards out-of-scope edits under root `app/` and `pages/` alongside `src/`, and `inspectAntiTampering` scans `src/`, `app/`, and `pages/` for newly added `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, and `oxlint-disable` suppressions (and rejects broad `app/` exclusions in ignore files).

## [3.0.1] - 2026-12-03

### Added

- **Explicit `'vite-plus/test'` runner import mandate across all agent profiles.**
  `vite-plus` bundles the test runner directly under `vite-plus/test` (`describe`,
  `it`, `test`, `expect`, `vi`), so standalone `vitest` is omitted from
  `devDependencies` by default (`overrides.vitest` remains pinned so transitive
  dependencies never pull a second Vitest copy). All five `templates/AGENTS*.md.tmpl`
  profiles, the UI starter specs in `examples/*/spec.input.txt`, and
  `docs/architecture-and-profiles.md` now instruct agents to import from
  `'vite-plus/test'` instead of defaulting to `'vitest'` out of training-data muscle
  memory (avoiding `TS2307` under strict `node_modules` isolation such as `pnpm`).
- **Repository header banner (`assets/banner.svg`)** in `README.md`.

## [3.0.0] - 2026-12-03

### Changed

- **Native zero-dependency ESM (`.mjs`) gate core with POSIX `.sh` wrappers.** All 16
  Node-backed quality gates, installer logic (`install-bundle.mjs`), manifest
  reconcilers, and workflow utilities migrated from hybrid Bash + inline `node -e`
  heredocs into pure, directly unit-testable ESM modules sharing a single source of
  truth (`scripts/gate-shared.mjs`), while retaining 100% backwards-compatible `.sh`
  CLI entrypoints for hooks and CI pipelines.
- **Modular documentation.** Split the 1,200+ line `README.md` into a concise
  overview backed by three focused guides under `docs/`
  (`architecture-and-profiles.md`, `gates-cli-reference.md`, and
  `operations-and-troubleshooting.md`).

### Added

- **Evidence-driven dynamic repair brief (`build-repair-brief.sh`).** Replaces the
  static 110-line repair playbook in `repair_agent` with a dynamic diagnostic brief
  computed from `specs/<feature>/evidence/*.json`, surfacing only active failing
  gates, truncated failure log tails, unchecked task owners, and targeted remediation
  rules.
- **Anti-tampering tree-fingerprint gate cache (`.specify/.gate-cache/`).** Heavy
  gates (`check-quality-gate`, `check-bundle-budget`, `check-contracts`,
  `verify-stitch-design`) skip redundant re-execution across `repair_gates` passes
  only when both the SHA-256 working-tree fingerprint matches **and**
  `evidence/<gate>.json` exists on disk with `status: "passed"`. Supports
  `--no-cache` and `SPECIFY_NO_GATE_CACHE=1`.
- **Deterministic active feature pinning (`pin-feature.sh` & `feature_dir` input).**
  Snapshots pre-existing `specs/*` folders before `speckit.specify` and pins the
  active feature in `.specify/.active-feature`, replacing silent lexicographic
  `sort -r | head -n 1` guessing across all gates and `design-audit.spec.ts` with
  hard `exit 2` disambiguation when multiple features exist.
- **Remote branch installation flag (`install.sh --branch=<name>`).** Allows piped
  `curl ... | bash -s -- --branch=<ref>` installations to test unmerged branches
  without falling back to `main` (also reads `SPECIFY_BUNDLE_BRANCH`).

### Fixed

- **Reference starter alignment across all 4 `examples/` archetypes.** Added v3
  machine-local `.specify/` state rules to `.gitignore` and
  `bootstrap-project-env.mjs`, aligned `env.ts` contracts (`JWT_ISSUER`,
  `NEXT_PUBLIC_STRIPE_KEY`), fixed Next.js hybrid Clean Architecture scope
  (`src/features/pricing,src/app/pricing`), replaced hardcoded `specs/habits/` in
  `2-react-vite/spec.input.txt`, added `src/core/*` to `SHARED_SCOPE_PATTERNS`, and
  pinned all four starter contracts in `tests/examples-integrity.test.ts`.

## [2.2.18] - 2026-12-01

### Added

- **The repair prompt now says the design master is the reference.** It had rules
  for ghost selectors, missing Playwright assets, missing design artifacts and
  unchecked tasks, but nothing about a *visual mismatch*: a repair window could read
  the gate's error, never open `designs/<screen-id>.html`, and ship a different
  design. A real run did exactly that — different eyebrow, headline copy, toggle,
  card surfaces, badges and CTA styles — and the only thing that caught it was the
  pixel comparison, which the old `warn` default then tolerated.

  The new rule is explicit: `specs/<feature>/designs/<screen-id>.html` IS the
  reference, the golden is rendered from it, port its structure/copy/surfaces/
  typography/spacing/states into the components (the same visible words, not a
  paraphrase), read `test-results/**/error-context.md` and the expected/actual/diff
  PNGs, and never edit `designs/**` or `routes-manifest.json`.

## [2.2.17] - 2026-12-01

### Fixed

- **A mismatch report could show only the size delta and hide the real gap.** A
  real run was reported as *"layout does not match … expected 1440x1032, rendered
  1440x1030"* — 2 px — while the two renders were **different designs**: different
  eyebrow, headline copy, toggle, card surfaces, badges, CTA styles and feature
  copy. Playwright does not diff pixels when the dimensions differ, so the size
  guard fired on the only number available and said nothing about the rest.

  The error now reports everything that was measured — `size: …`, `pixels: X%` or
  `pixels: not compared (the dimensions differ, so content differs)`, and
  `limits: …` — in one line, and the tolerated path keeps the same detail in its
  warning. A number that hides the bigger number is worse than no number.

## [2.2.16] - 2026-12-01

### Added

- **`defaults` in `routes-manifest.json`: the visual policy stated once.** The
  strictness knobs (`tolerance`, `onMismatch`, `maskSelectors`) could only be set
  per screen, so a manifest drifted: one screen stayed lenient because nobody
  copied the values. A manifest-level `defaults` object is now merged into every
  screen, with the screen's own fields winning and its `tolerance` merged key by
  key. To demand the design exactly:

  ```json
  "defaults": {
    "onMismatch": "fail",
    "tolerance": { "maxDiffPixelRatio": 0.005, "sizeToleranceRatio": 0, "threshold": 0.1 }
  }
  ```

  `sizeToleranceRatio: 0` means any missing or extra content fails; `threshold`
  tightens the per-pixel colour distance (Playwright's default is 0.2). Masks stay
  empty unless a region is genuinely dynamic — a mask is a hole in the comparison.

## [2.2.15] - 2026-12-01

### Added

- **`reopen-repair.sh`: the sanctioned way to reopen a finished run.** A run can
  reach `completed` with a verdict of `pass` and then have a gate invalidated —
  a stricter rule lands, a flaky check is re-run, an audit is repeated with better
  evidence. `resume` refuses (`completed` is terminal), the ledger still shows the
  derived tick, and the old `verification.json` is still on disk ready to certify
  code nobody audited. Doing this by hand is four steps in the right order, and
  that is exactly the kind of sequence a human gets wrong at 23:00.

  The script refuses a run that is still `running` and a run whose evidence is all
  green (nothing to repair), then:

  1. reconciles the task ledger so derived ticks match the evidence again;
  2. moves `verification.json` and `VERIFICATION_REPORT.md` aside as
     `.stale-<timestamp>` (kept for audit, unable to certify);
  3. rewinds `state.json` to `repair_gates` with a timestamped backup;
  4. prints the two commands that follow (`--reset --source=human`, `resume`).

  It reads evidence and never writes it, supports `--dry-run`, `--run`, `--step`
  and `--feature-dir`, and ships in the installer. `tests/reopen-repair.test.ts`
  pins both refusals and all three effects.

  It detects the top-level indentation instead of assuming two spaces: the engine
  re-serialises the run's `workflow.yml`, and a real snapshot had the top-level
  steps at column 0, which made the first version refuse a valid run.

## [2.2.14] - 2026-12-01

### Fixed

- **A tolerated mismatch could hide a layout that does not match the design.** The
  `warn` default for screens without a seed was meant to absorb unprovable
  comparisons, but "no seed" only means "no data was provided" — it says nothing
  about the layout. A real Next run was tolerated at **1440×1032 vs 1440×900**
  (132 px of missing content, 8 % of pixels) and **360×1663 vs 360×1981** (318 px
  extra, 13 %), and the gate reported fidelity. The audit now measures the element
  size from the failure itself: a width or height delta above
  `tolerance.sizeToleranceRatio` (default **2 %**) fails **even under `warn`**,
  naming the expected and rendered sizes and pointing at `designs/<screen>.html`.
  Pixel noise stays tolerable; missing or extra content never does. The warning also
  records the measurement now, so a tolerated mismatch is never a shrug.

## [2.2.13] - 2026-12-01

### Fixed

- **The visual gate could grade an application it did not start.** `webServer` ran
  with `reuseExistingServer: !CI`, so a leftover dev server — or an unrelated app —
  answering on the default port was adopted and compared against the design master;
  the verdict was about the wrong application. When the port is busy, the framework
  does not even fail loudly: verified live, `npx vite` prints "Port 5173 is in use,
  trying another one..." and serves **5174** while Playwright keeps polling 5173, so
  the tests hit the intruder or the run times out with "Timed out waiting … from
  config.webServer" — which reads like a design mismatch.

  `verify-stitch-design.sh` now resolves the port (URL, `PLAYWRIGHT_PORT`, `PORT`,
  then the framework default) and **fails fast with exit 2** when something is
  already listening, naming the remedy (`lsof -ti tcp:<port> | xargs kill`) and the
  escape hatch (`PLAYWRIGHT_PORT=<free port>`). `reuseExistingServer` is `false` in
  all configs, so a server is never adopted. This is the rule
  `check-dev-entrypoint.sh` already applied; the visual gate now agrees with it.

## [2.2.12] - 2026-12-01

### Fixed

Five defects that made a **Next.js** feature unreachable, all found on one run
(`nextjs-app`, plan declaring a hybrid `src/app/pricing` + `src/features/pricing-tier-selector`
layout):

- **`--scope` was single-valued, so a hybrid layout was a permanent violation.**
  The plan and `tasks.md` declared both directories; the gate accepted one, so the
  other half of the feature was "outside scope" by construction — 19 violations per
  pass, unfixable by any repair window. `--scope` now accepts a comma-separated
  list: blast radius matches any entry, env-config scans each (`--path` is
  repeatable), and the test filter falls back to the **full suite** when the scope
  is a list (stricter, never weaker).
- **The Next.js app shell was not exempt.** Vite's `src/main.*`/`src/App.*`/`src/index.*`
  are shared; Next's `src/app/layout.*`, `src/app/page.*` and `src/app/globals.css`
  were not, so touching the root layout tripped blast radius. Both root and `src/`
  variants are now shared.
- **Vitest collected the Playwright specs.** `vp test` died on
  `tests/design/design-audit.spec.ts`, `tests/e2e/*.spec.ts` and even
  `.specify/templates/design-audit.spec.ts` with "Playwright Test did not expect
  `test.describe()` to be called here". The agnostic template now ships a
  `test.exclude` covering `.specify/**`, `tests/design/**`, `tests/e2e/**`,
  `e2e/**`, `.next/**`, report dirs.
- **The visual gate waited for a port nothing listens on.** `playwright.design.config.ts`
  defaulted to Vite's 5173 while `next dev` serves 3000, so Playwright spent 30 s
  (then 180 s) and failed with "Timed out waiting … from config.webServer" — which
  reads like a design mismatch. The port is now derived from the framework
  (`package.json` dependency first, config file as fallback: Next/Nuxt 3000, Astro
  4321, else 5173), and the readiness timeout is 180 s, overridable with
  `PLAYWRIGHT_WEB_SERVER_TIMEOUT`.
- **A skipped bundle gate wrote no evidence, so `[verify:bundle]` could never tick.**
  `next build` writes `.next/`, the gate looked for `dist/`, skipped, and the run
  stalled on one underived checkbox. It now resolves `.next/static`,
  `.output/public`, `.svelte-kit/output/client`, `build` and `out` before skipping
  (measured on the real Next app: 577 KB total, largest chunk 223 KB — passes).

## [2.2.11] - 2026-12-01

### Fixed

- **The audit read a skill from outside the workspace and died.** A run's auditor
  called `read_file ~/.gemini/skills/impeccable/SKILL.md`. Under a managed account
  the admin control pins `outside_workspace_file_access_policy: ALWAYS_ASK`, an
  ask is a deny in print mode, and the denial cancels the whole turn: no verdict,
  three windows wasted. `AUDITOR.md` no longer tells the agent to activate the
  skill by reading it; the checklist is inline and self-contained, with an explicit
  "do not read outside the workspace" note.

- **`HTTP_PROXY` broke the visual gate's dev server.** `verify-stitch-design.sh`
  failed with `net::ERR_CONNECTION_REFUSED at http://localhost:5173/` because the
  environment exported `HTTP_PROXY` without `NO_PROXY`, so Playwright's `webServer`
  readiness check got a 403 from the proxy. The gate now exports
  `NO_PROXY=localhost,127.0.0.1` (preserving any existing entries) before invoking
  Playwright. Diagnosed by the auditor itself, which reproduced it with
  `DEBUG=pw:webserver`.

## [2.2.10] - 2026-12-01

### Changed

- **The audit window is 25 minutes, not 15.** The agent CLI connects every
  configured MCP server *before* the turn starts, and a server that never connects
  costs ~3 minutes, twice: a real run measured **6 minutes of startup** before the
  auditor could type anything. At 900 s that left 9 minutes for re-running five
  gates and writing the verdict — a coin flip. `verify` and `verify_retry` are now
  1500 s. The repair window stays at 900 s: that ceiling exists to bound a hang,
  and it is the one the cost model depends on.

### Documented

- **`--dangerously-skip-permissions` is overridden by admin controls on managed
  accounts.** A run showed `Enforcing ToolPermission = proceed-in-sandbox (admin
  policy … current: always-proceed)`: the preset is pinned regardless of the flag,
  so any command that must leave the terminal sandbox becomes an *Ask*, and in
  print mode an Ask is a deny that cancels the turn (`soft-denying tool
  confirmation "Bash"`). Three audit windows (382 s, 390 s, 411 s) produced
  nothing that way. `SPECKIT_AGY_ALLOW_ALL_TOOLS=1` cannot help; a
  `command(...)`/`command(*)` allow rule does, because allow/deny/ask are layered
  on top of the preset. README documents it next to the agy permission section.

## [2.2.9] - 2026-12-01

### Fixed

- **The final audit could silently produce nothing.** A run passed all five gates
  (quality 28 tests, contracts, visual 3/3, bundle, tasks 55/55), reached `verify`,
  and then failed with `verdict: missing`. Three agent windows — 382 s, 390 s and
  411 s — wrote not a single file, because the CLI soft-denied the **Bash** tool and
  cancelled the invocation:

  ```
  Print mode: soft-denying tool confirmation "Bash" at step 21
  CancelCascadeInvocation requested
  ```

  `--dangerously-skip-permissions` was set and does not cover it, the same way it
  does not cover `McpTool`. An auditor whose protocol is "re-execute the commands"
  cannot work on a runtime that refuses to run one, and nothing said so.

  `check-verification-verdict.sh` now prints that cause when the verdict is missing,
  and names the remedy (re-dispatch through an integration that can execute shell:
  `codex exec` and `pi -p` were both verified to run shell non-interactively in the
  project). `AUDITOR.md` gains rule 5b: if the terminal is denied, write the verdict
  as a **reject** with `no_execution_capability` and the commands you could not run
  — a legible failure instead of an empty file.

## [2.2.8] - 2026-12-01

### Fixed

- **The visual gate could not grade a screen whose data lives in the browser.**
  The audit only knew how to mock HTTP (`fixtures` → `page.route`). A real SPA
  persisted in `localStorage['habit-tracker:v1:state']`, so the manifest's
  `/api/v1/habits` mock fed nothing, the page rendered its empty state, and the
  dashboard came out 235 px shorter than the design master — a difference no edit
  to the app could produce. The audit now seeds storage before navigation:

  ```json
  "storage": { "localStorage": { "habit-tracker:v1:state": "./fixtures/state.json" } }
  ```

  The file must be the **persisted envelope the app parses**, not the view model
  the design draws; the design-assets prompt now says so, because a fixture in the
  wrong shape is silently rejected and looks exactly like a missing seed.

- **Flexible by design, so the gate stops killing runs over what it cannot prove.**
  Three knobs, all resolved from the manifest per screen:
  - `tolerance.maxDiffPixelRatio` / `maxDiffPixels` / `threshold` — previously the
    audit hardcoded `0.05` in the assertion, which made the documented
    `SPECIFY_DESIGN_TOLERANCE` config knob a dead letter.
  - `onMismatch: "fail" | "warn"`, defaulting to **fail when the screen declares a
    seed** (the app was given the data the design shows, so a difference is a
    regression) and **warn when it declares none** (the comparison is not fair).
  - `maskSelectors` for values the design invents and the app computes.

  A tolerated mismatch is never silent: the audit prints
  `[DESIGN-AUDIT] warning: …`, the gate prints it again and stores it under
  `warnings` in `stitch-design.json`.

## [2.2.7] - 2026-12-01

### Fixed

- **The design seal included a file the workflow writes after sealing it.** The
  visual gate refused every UI run with *"the design master changed after the
  design gate approved it"*, naming a hash difference, while the screens were
  untouched. `design-seal.sh` hashed every file in `designs/`, including
  `DESIGN_CRITIQUE.md` — written by `impeccable-critique` minutes after
  `check-design-artifacts` seals. Measured on a real run: the recorded seal
  `49ba9a6c…` and the directory matched **byte for byte** once that one file was
  excluded, so the gate was accusing the agent of editing a file the workflow had
  just created. The seal now excludes it; every other file still moves the hash.
- **No task could ever be marked in a UI feature that has a visual gate.**
  `mark-task-done.sh` treats any file under `src`, `tests`, … newer than
  `quality-gate.json` as "source edited after the gate" and refuses. The visual
  gate re-renders the golden screenshots under `tests/design/__snapshots__/` (git-
  ignored build output, and it always runs after the quality gate), so the evidence
  was permanently stale and the tool refused every call: a real run finished with
  **3 of 55 tasks ticked with all the code written**. Derived artifacts are now
  skipped — anything git ignores, plus the known report/snapshot directories — so
  "stale" means an actual source edit again.
- **`--dry-run` printed `marked T001`** without writing anything. An agent reads
  that output; it now says `would mark`.

## [2.2.6] - 2026-12-01

### Fixed

- **The design fallback was a soft guarantee; a denied MCP call kills the turn.**
  2.2.5 told the agent to fall back to wireframes when Stitch is unavailable. That
  cannot work on this class of CLI. From the run's own log:

  ```
  12:10:28.542  Print mode: soft-denying tool confirmation "McpTool" at step 26
  12:10:28.543  Tool confirmation ... (approved=false)
  12:10:28.543  CancelCascadeInvocation requested
  12:10:28.564  Stopping conversation stream
  ```

  The first McpTool call is soft-denied, the invocation is cancelled, and the turn
  ends with no output. `--dangerously-skip-permissions` was active
  (`auto-approving all tool permissions`) and does not cover this path — MCP tool
  confirmations go through `tool_confirmation_manager`. The model never gets to
  decide anything, so no prompt wording can rescue the window.

  `design-assets` now writes the deliverable **before** the MCP step: step 2b
  writes one self-contained wireframe HTML per screen plus `tokens.css`, the
  manifest and the fixtures, straight to disk. Step 2c makes MCP an upgrade from
  there: if a Stitch call is denied or the server cannot authenticate, the
  wireframes stay, MCP is not retried, and the run continues. Stitch-enabled runs
  still get their screens replaced when Stitch works.

  A prompt test pins the ordering, so the wireframe write cannot slide back below
  the first MCP call.

## [2.2.5] - 2026-12-01

### Fixed

- **A denied MCP tool ended the design window with zero artifacts.** In a real
  run `design-assets` produced nothing and reported only
  `jetski: no output produced — a tool required the "mcp" permission ... auto-denied`,
  while `--dangerously-skip-permissions` was demonstrably active and the CLI log
  showed the real cause: `OAuth setup failed for stitch: OAuth client ID required`.
  No `permissions.allow` rule can fix a server that cannot authenticate, and the
  step's own documented fallback ("If Stitch is unreachable ... fall back to local
  wireframe HTML") was not taken.

  The prompt now states that an unavailable or denied MCP tool is **not** a stop
  condition: it must take the wireframe path and still produce the screens,
  `tokens.css`, the manifest and the fixtures, because a window that ends with
  zero files is a failed window whatever the tooling did. `design_artifacts`
  names the remedy in its failure output (`-i enable_stitch=false`) instead of a
  generic "generate them".

## [2.2.4] - 2026-12-01

### Fixed

- **The workflow could not start: `guardrails` inherited the engine's 300 s
  default.** A fresh run died with `Prompt timed out after 300 seconds` before a
  single step of the lifecycle ran. The agent CLI's own log names the cause: it
  waits for every configured MCP server before the session starts
  (`MCP: 1 server(s) still connecting after 3m0s: <server>`), so the model never
  saw the prompt. Even on a healthy machine `guardrails` measured 207 s, which is
  69 % of the default.

  Every prompt step now declares its own timeout, sized against measured
  durations: `guardrails` 900, `audit-spec` 900, `design-assets` 1800,
  `impeccable-critique` 1800. The repair windows stay at 900 for cost control. A
  schema test fails if any prompt step stops declaring a timeout, so the default
  cannot come back silently, and the README says to read the CLI log first when a
  prompt step times out with no output at all.

## [2.2.3] - 2026-11-30

### Fixed

- **Bootstrap left its own protected files untracked, so the blast radius gate
  blamed the agent for them.** `bootstrap-project-env.sh` materializes
  `playwright.design.config.ts` and `tests/design/design-audit.spec.ts`, both
  `PROTECTED_PATTERNS`. It only committed them when `.specify/` (or a gate
  config) was dirty. In a repository whose first bootstrap had already committed
  `.specify/`, the second one materialized the assets, found `.specify/` clean,
  and committed nothing: the quality gate then failed at `blast_radius` with
  "Modification to protected tooling/gate file detected", before it read a line
  of application code, and neither editing nor deleting the files was legal.

  The trigger is no longer a list of names. The script snapshots what is untracked
  before it writes anything and commits, at the end, every file that became
  untracked during the run: a file is committed because it was **created**, not
  because somebody remembered to add it. That covers a template, a profile or a
  framework nobody has written yet, and it is the reason `tests/bootstrap-tooling-invariant.test.ts`
  can assert the outcome instead of the mechanism: it boots the real script twice
  across react, vanilla, fullstack, api, undeclared-profile, Next, Nuxt, Astro,
  Remix and SvelteKit, with `has_ui` both ways, and then runs the real
  `check-blast-radius.sh --check-scope` — 13 cases, red without the fix and green
  with it. `.gitignore` is excluded on purpose: it works while untracked and is
  neither protected nor a gate input. Modified *tracked* tooling is still left
  dirty, because that is tampering and the gate has to see it.

- **The formatter graded prose and the package manifest, which the agent cannot
  touch.** Two real runs (`react-vite`, and previously `api-service`) had
  `gate_quality` red on exactly nine files — `AGENTS.md`, `README.md`,
  `package.json` and four `specs/*.md` — with zero lines of code involved. The
  workflow writes the prose, `npm pkg set`/the reconciler write the manifest, and
  the repair prompt forbids file-tool edits to `package.json`, so the prescribed
  `vp check --fix` was a shell command the dispatched agent did not have. All
  three Vite config templates now ignore `*.md`, `**/*.md` and `package.json` in
  both `lint.ignorePatterns` and `fmt.ignorePatterns`, and
  `check-quality-gate.sh` covers projects still running an older config: when
  **every** unformatted file is prose or the manifest, the gate formats them
  itself and re-runs the check. One source file in the list keeps the normal,
  agent-owned failure.

- **`speckit.implement` could write nothing and still be recorded as
  `completed`.** The engine reports success from the CLI's exit code, and a
  headless CLI with no write or shell tools exits 0 having done nothing. A real
  run reached the gates with 44 of 44 implementation tasks untouched, failed all
  four of them for that single reason, and then spent 40 minutes in a repair
  window that could not write either. New `implement_baseline` /
  `implement_progress` steps bracket the auto-continue implement window with the
  same `repair-loop-guard.sh` fingerprint the repair loop uses: pending tasks plus
  an unchanged tree now fail immediately and name the capability cause (no write
  tools, no shell, CLI not dispatching) instead of spending three repair windows
  to learn it. `repair-loop-guard.sh` gained `--label` so the message blames the
  implement agent, not the repair agent.

- **A bundle with no JavaScript certified itself as "passed".** `react-vite`
  shipped `dist/index.html` plus 2 KB of CSS and the gate reported
  `passed`, which the run read as one solved gate while the application did not
  exist. Evidence now records `metrics.js_assets` and `metrics.empty`, the console
  says "this pass measures nothing", and when a declared entry
  (`src/main.*`, `src/App.*`, `app/page.*`, `pages/index.*`) produced no JS asset
  at all the gate fails: a build that drops the entry is broken, not small. A
  project with no JS entry keeps passing as before.

- **A formatting-only failure in SOURCE code was still a dead end.** With the
  prose fix in place, `react-vite`'s gate went red on exactly four unformatted
  source files (`StreakCalculator.ts`, `LocalStorageHabitRepository.ts`,
  `HabitErrorBoundary.tsx`, `habits.css`) while everything else in that project was
  green: 9 tests passed and the build compiled. The only remedy the evidence named
  was `vp check --fix` — a shell command the dispatched agent does not have — and
  the repair window spent 54 minutes writing nothing. `check-quality-gate.sh` now
  treats **formatting as mechanical**: when the only finding is formatting (the
  tool reports lint/type problems on their own line) it runs `vp fmt` on those
  files and re-runs the check. `vp check --fix` is deliberately NOT used, because
  it would also silence lint and type findings; a report that carries any lint,
  type, complexity, test or build failure is still the agent's to fix, and a
  protected path is still escalated instead of rewritten. The repair prompt says
  it too: a file edit is a valid repair, a missing terminal is not a dead end, and
  whitespace is not the work.

- **The shipped `vite.config.ts` was not formatter-clean**, so the only path to a
  green `code_quality` ran through the bootstrap's `vp fmt` repair step. The
  template now writes `complexity` unquoted, which is what Oxfmt produces, and
  `tests/extensions-hooks.test.ts` asserts the rule rather than its spelling.

## [2.2.2] - 2026-11-30

### Fixed

- **A feature-level flag decided the project's dev script.** `has_ui` describes the
  FEATURE, but `bootstrap-project-env.sh --has-ui=true` passes an empty
  `--profile` to the reconciler, which read that as "this project is a Vite app"
  and wrote `dev: "vp dev"` plus `@vitejs/plugin-react` into a headless API. A
  real run shipped a `completed` feature whose `npm run dev` booted a Vite server
  with no app to serve. An *undeclared* profile is now corroborated by the tree
  (`index.html`, or JSX under `src/`, bounded walk); an explicit
  `--profile=react|vanilla|fullstack` still wins, because a fresh React seed has
  no entry file yet (the feature creates it), and a non-Vite framework (Next,
  Nuxt, Astro, Remix, SvelteKit) renders a UI by definition. Without evidence of
  a UI, the bundle removes a `dev` script it owns and says why instead of
  inventing one.

- **The formatter and the anti-tampering gate asked for opposite things.**
  `bootstrap-project-env.sh` materializes `tests/design/design-audit.spec.ts` and
  `playwright.design.config.ts` from the bundle, unformatted. `vp check` reported
  them, `check-blast-radius.sh` forbids editing them (an agent that can edit the
  audit can make the audit pass), and the file that could exclude them from the
  formatter — `vite.config.ts` — is protected too. Both allowed remedies were
  illegal, so a repair window could only burn its 900 seconds. All three Vite
  config templates now list `tests/design/**` and `playwright.design.config.ts` in
  `IGNORED_GENERATED_PATHS` (which feeds both `lint.ignorePatterns` and
  `fmt.ignorePatterns`), and `check-quality-gate.sh` distinguishes this case: when
  *every* unformatted file is protected it fails with
  `code_quality_protected_formatting` and says "STOP and escalate to a human"
  instead of prescribing `vp check --fix`. `tests/gate-protected-formatting.test.ts`
  keeps the gate's mirror of `PROTECTED_PATTERNS` in sync and asserts the
  templates ignore both paths.

- **The UI specs demanded Testing Library and nothing installed it.** The example
  spec says "Unit tests using Vitest and Testing Library for user interactions",
  but no template, script or prompt mentioned the package, so agents hand-rolled
  `createRoot` + `dispatchEvent` tests. Those do not work: assigning
  `input.value` directly bypasses React's value tracker, `onChange` never fires,
  state stays empty and a filled-in form is rejected by its own submit handler
  (measured: `expected "vi.fn()" to be called 1 times, but got 0 times`).
  `templates/package.json.tmpl` now ships `@testing-library/react` and
  `@testing-library/user-event`, the reconciler installs them for the `react`
  profile (and prunes them from non-React seeds), and a test pins both directions.

- **`AGENTS.md` told agents to run a command its own gate rejects.** The template
  line for the visual gate was
  `SPECIFY_HAS_UI=true verify-stitch-design.sh --tokens-only`, which
  `verify-stitch-design.sh` refuses outright ("--tokens-only is incompatible with
  --require-ui"), exactly as `guardrails.md` explains. Agents copied it into
  `tasks.md`, producing a `[verify:design]` task that could never pass. Both
  AGENTS templates now run the full gate.

- **The examples' launch commands were unverified and one installed the wrong
  archetype.** `examples/4-vanilla-web` has no React dependency, so
  `install.sh`'s auto-detection fell through to `react`: a zero-framework example
  got `AGENTS.react.md`, the React `vite.config.ts`, and `@vitejs/plugin-react`,
  `@shadcn/lint` and `jsdom` added to its manifest. Every README now pins
  `--profile` explicitly, installs are documented to run from a copy (in place, the
  workflow `git init`s a nested repository under `examples/` that the outer repo
  cannot guard), and `2-react-vite` / `4-vanilla-web` ship the `index.html` their
  own `build: "vp build"` needs. `tests/examples-readme.test.ts` now parses the
  READMEs and holds every flag, workflow input and `$(cat ...)` reference to the
  real contract, which is what would have caught this: the previous suite only
  checked that the starter files existed.

- **`bootstrap_deps` compared a rendered boolean against a literal.**
  `workflow.yml` tested `[ "{{ inputs.has_ui }}" = "true" ]`, but the workflow
  renders a Python boolean, so `has_ui: true` arrives as `True` and the clause was
  always false. On a re-run whose `node_modules` existed but `@playwright/test`
  did not, the dependency install was skipped, the visual gate went red, and the
  repair agent — which has no shell — stalled on it. The step now normalises with
  `case ... in true|True|1)`, and `tests/workflow-integrity.test.ts` fails if any
  shell payload ever compares an interpolated input against `"true"`/`"false"`
  again.

- **`--has-ui=False` was not recognised, so a headless API project was bootstrapped
  as a React app.** The workflow renders `--has-ui={{ inputs.has_ui }}` by
  stringifying a Python value, so the argument arrives as the text `False`.
  `bootstrap-project-env.sh` tested `[ "$HAS_UI" = "false" ]`, missed it, left
  `RESOLVED_PROFILE` empty and fell through to the React/Vite branch. That branch
  wrote `dev: "vp dev"`, added `@vitejs/plugin-react`, `@shadcn/lint`,
  `@playwright/test` and `@axe-core/playwright`, and replaced the project's real
  `build` with `vp build`. The red bundle gate (`Cannot resolve entry module
  index.html`) and a 400-second repair window that could not run a single command
  both trace back to that one capital letter. Every spelling of the boolean is now
  normalised once, before any comparison, and the failure mode is no longer
  fail-open. `reconcile-package-manifest.mjs` gets the same treatment: its CLI
  parsed two flags with `!== 'false'`, so a capitalised value silently enabled
  seed mode (rewriting every script and dependency) or the visual design gate.

- **`check-dev-entrypoint.sh` could not see the `dev: "vp dev"` lie it exists to
  catch.** Its `hasUi` heuristic trusted `dependencies.react` and
  `devDependencies['@vitejs/plugin-react']` — a dependency the installer itself
  added to headless projects. The gate therefore declared a UI and stayed silent
  while the workflow reported `completed` for a project whose `npm run dev` boots
  a Vite server with no app to serve. "Has a UI" is now read from the source tree
  only: `index.html`, a components directory, or JSX anywhere under `src/`
  (bounded walk). A dependency is not evidence of a UI.

- **A cross-family profile change no longer rewrites `build`.**
  `BUNDLE_DEFAULT_SCRIPTS.build` lists both toolchains (`vp build` and
  `vp pack`/`tsc`), so "this value is a bundle default" was not proof that the
  current profile should replace it: the API profile's `vp pack src/main.ts` was
  silently turned into `vp build`, and `vp build` needs an `index.html`. A
  same-family correction is still applied; a different toolchain is kept and
  reported as `! script build kept ...` so the manifest never silently gains a
  build it cannot run.

- **A headless API project shipped a `dev` script that served nothing.**
  `--profile=api` says the *project* has no UI; it does not say the *feature*
  starts a process. A domain library declares `{"kind":"none"}` and has no
  entrypoint, yet the seed wrote `dev: "npm run dev:api"` +
  `dev:api: "tsx watch src/main.ts"` for it. The audit rejected that (a script
  pointing at a `src/main.ts` nobody creates) and the repair left
  `dev: "vp dev"` behind — a built-in that always boots the Vite dev server,
  which in a project with no Vite app answers **404** on `/` and `/index.html`.
  Nothing failed, so the dead script shipped.

  `reconcile-package-manifest.mjs` now reads `specs/<feature>/runtime.json`
  (`http` wins over `none`, `''` when no contract exists yet) and writes
  `dev`/`dev:api` — and adds `tsx` — only for a declared HTTP runtime. It also
  *removes* the bundle-owned pair from a seed or a headless feature, which makes
  a re-run of `install.sh` / `bootstrap-project-env.sh` stop reopening the
  audited defect. A script a human typed is still never deleted, and `build`
  keeps its old assumption on purpose: the quality and bundle gates execute it,
  so a wrong value fails loudly. Nothing executes `dev`, which is why it needed
  a gate of its own.

  `check-dev-entrypoint.sh` closes that gap in the `kind:"none"` branch: it
  fails on a `dev:api`/`start:api` whose entry file does not exist, and on a
  `dev: vp dev` inside a project with no UI surface (`index.html`,
  `src/components`, React). A project that really has a UI is untouched.

## [2.2.1] - 2026-11-28

### Added

- **`watch-run.sh`: an unattended run survives a model hang.** The engine has no
  `retry` for a `prompt` step, so a timeout ends the run and waits for a human to
  type `workflow resume`. A real run lost two hours that way — the loop was not
  slow, it was stopped. The script resumes across exactly that failure and refuses
  every other: a real error is reported instead of retried, a `paused` run is left
  for the person it is waiting for, and the resumes are capped (6 by default, so a
  model that hangs every time cannot loop).

  Installed and preflighted like every other script: `check-bundle-preflight.sh`
  requires exactly what the installer ships.

### Changed

- **A repair window is bounded at 900s instead of 1800s** (`repair_agent` and
  `verdict_repair_agent`). The timeout is both what surfaces a hang and the ceiling
  on wasted wall clock: at 1800s two hangs cost an hour before anyone could act.
  `implement-auto` keeps no timeout on purpose — it is a `command` step, the engine
  gives it none, and there a long window is real work.

### Fixed

- **The formatter could be switched off through an ignore file.** `vp check`
  reads `.prettierignore` and `.gitignore`, so an entry there is `ignorePatterns`
  through another door — `src/` takes the whole application out of the formatting
  check and the gate grades an empty set. A real run created an **untracked**
  `.prettierignore` (legitimately, to stop the formatter rewriting the auditor's
  report) and nothing audited what else it could exclude, because an untracked
  file never shows in a diff. Entries covering all of `src` are now a
  tampering violation; a narrow carve-out such as `src/legacy/` stays the
  project's decision.

- **The visual gate's config was editable, and a real run edited it.** Registering
  a second Playwright project for a feature's own browser audit is legitimate —
  which is why the template now ships it: `tests/a11y/` gets a project of its own,
  conditional on specs existing there (Playwright fails a project that matches no
  tests). With that in place `playwright.design.config.ts` joins
  `PROTECTED_PATTERNS`, and the bootstrap formats it, because protecting a file
  the formatter rewrites only works when the tool leaves it clean.

- **A green gate left the previous failure's log next to it.** `quality-gate.log`
  was only written on failure, so a passing run kept the old text and an
  independent audit had to explain it away in its own report ("the output file of a
  past failure, not a status artifact"). The log is removed on a pass.

### Fixed (gotcha)

- **A multi-line `case` inside `$( ... )` breaks bash 3.2 at run time, and
  `bash -n` accepts the same file.** macOS ships bash 3.2; the CI runs on Linux.
  The ignore-file scan collects into an array instead. Two variants of the same
  trap were hit while writing it: an empty `case` pattern (`''|...`) and a quoted
  `'#'*` inside a substitution.


## [2.2.0] - 2026-11-27

### Fixed

- **A protected gate config that was merely unformatted was unrepairable.**
  `vite.config.ts` became a `PROTECTED_PATTERNS` entry, and `vp check` still
  formats it — so a config with a missing newline failed `code_quality` in about a
  second with no legal repair. A real run burned **13 gate attempts** and a
  30-minute repair window on exactly that, then died on `Prompt timed out after
  1800 seconds`. The offending files were `vite.config.ts` and a
  `vitest.config.ts` the agent had just created, both missing a trailing newline;
  the quality gate's own log was the only place that said so.

  `bootstrap-project-env.sh` now formats both configs with `vp fmt` (not bare
  `oxfmt`, which applies its own defaults and produces output `vp check` rejects),
  and the tooling baseline commit carries them — a formatted-but-dirty protected
  file would be the same dead end one step later. Protecting a file the tool itself
  rewrites only works if the tool is the one that leaves it clean.

- **The workflow's conditional template syntax was never rendered, so agents and
  gates were handed `{% if %}` as literal text.** The engine substitutes
  `{{ ... }}` and nothing else; `{% %}` blocks are not evaluated, which means the
  block is always included and **both** branches of an `{% else %}` are delivered.
  Three fields were affected, all captured from a real run:

  *Prompts.* The guardrails prompt — the one that forbids touching
  `vite.config.ts`, tests and gate scripts — arrived as `{% if inputs.scope %}`
  followed by "All work is restricted to slice ''". The instruction that confines
  the agent to a feature slice was empty and wrapped in noise. The designer prompt
  had `{% else %}` branches, so it shipped two contradictory protocols at once
  (Stitch and local wireframe). Both are now shell steps that print the clause and
  are interpolated with `{{ steps.<id>.output.stdout }}`.

  *`input.args` of `command` steps.* `/speckit.plan A dialog {% if inputs.scope
  %}--scope={% endif %} --with-viteplus {% if ... %}--with-stitch{% endif %}` was
  the literal argv of every slash command: `--with-stitch` was always passed, even
  with Stitch disabled.

  *`run:` of shell steps.* The quiet one: `bash check-quality-gate.sh {% if
  inputs.scope %}--scope={% endif %}` makes bash pass `{%`, `if`,
  `inputs.scope`, `%}--scope={%`, `endif`, `%}` as six arguments. The gate scripts
  ignore unknown arguments, the run continues **unscoped**, and the blast radius
  falls back to auto-detection from `git status` instead of the declared slice.

  The scope flag is now computed once (`flag_scope`) and shared by the six gate
  invocations and the four slash commands. `tests/workflow-prompts.test.ts` walks
  the YAML and fails if any `${%`-style tag reaches `prompt`, `run` or `args`.

  Conditional branching itself is supported — as a `type: if` step with
  `condition`/`then`/`else` — but that chooses between steps; it cannot wrap a
  paragraph inside one.

## [2.1.1] - 2026-11-27

### Fixed

- **Installing from a release no longer loses the version.** `BUNDLE_VERSION` was
  resolved while `BUNDLE_ROOT` still pointed at the directory the script was
  launched from — but on `--zip` and `--release` the real bundle root is a temp
  directory created after the flags are parsed. Every remote install therefore
  printed `⚠️ Could not resolve bundle.version` and nothing recorded which version
  had been installed, on exactly the path the README recommends. The version is
  now resolved once the bundle root is final, and the `--zip` e2e asserts the
  banner carries the version from the unpacked manifest.

## [2.1.0] - 2026-11-27

### Fixed

- **The gates could be satisfied by moving the things they measure.** Three
  holes, all of them an agent editing the apparatus instead of the code:

  *The design master was editable mid-run.* `verify-stitch-design.sh` re-renders
  the goldens from `designs/<screen>.html` on every run, so an agent that edits
  the master is compared against its own edit. A real run did exactly that: it
  added `min-height: 2.75rem` to a screen at 13:39, the visual gate re-ran at
  13:44 and passed. The auditor never saw it, because the audit protocol is
  explicitly "from-scratch, not a diff review". `check-design-artifacts.sh` now
  seals the master (new `design-seal.sh`) into `design-artifacts.json`, and the
  visual gate recomputes the seal and refuses to grade a reference that moved,
  naming `check-design-artifacts.sh` as the deliberate way to re-seal.

  *`vite.config.ts` and `tests/design/**` were editable.* The gate config is where
  the gate is configured, and the vendored audit spec is the audit. Both are now
  `PROTECTED_PATTERNS`. That only holds because the React and vanilla templates
  now ship the vitest `test` block (`jsdom`, and `exclude: ['tests/design/**']`)
  the run had to add by hand to make the suite execute at all — protecting a file
  the template does not provision is how a workflow becomes unrepairable.

  *The anti-tampering check only audited deletions.* It grepped `^-` lines for a
  deleted rule, so one added `ignorePatterns: ['src/**']` took every rule away
  from `src/` and the gate reported green. Additions are audited now: added
  `ignorePatterns`, `typeCheck`/`typeAware` set to `false`, and quality rules
  retuned to `off`/`warn` are all violations. The check still reads the working
  tree, so a committed decision stays audited history and an unrecorded edit does
  not.

  What none of this fixes: an agent can still re-run `check-design-artifacts.sh`
  to re-seal a moved master. That is deliberate — it is a logged, visible act,
  which is the difference between a decision and an accident — but it is a
  detector, not a lock.

### Changed

- **Reinstalling the bundle no longer downgrades a project's toolchain.** The
  reconciler compared `devDependencies.vite` with the template pin and rewrote it
  whenever the two differed — including when the project had deliberately moved
  ahead, in which case a reinstall pulled it **backwards** and said so in one line
  of `notes`. It now keeps a newer core, prints both versions, and names the
  command that reads the matching engine (`vp toolchain vite-plus-core`). It also
  aligns `overrides.vite` to the version it kept, because a kept bump whose
  override stayed behind is exactly npm's `EOVERRIDE` abort. Pass
  `--allow-toolchain-downgrade` to `install.sh` or `bootstrap-project-env.sh` to
  force the pin back.

  This is the third instance of the failure the rest of this release is about: a
  tool overwriting the operator's tree and reporting it as a line of noise. The
  README now separates what is the project's to bump from what is the bundle's,
  and makes the `vp toolchain` step explicit — keeping a newer core without moving
  `vite-plus` does not fail a gate with a readable message, it stops `vp` booting
  entirely.

### Fixed

- **The type environment was missing, so the gate graded code the agent never
  wrote.** With `lint.options.typeCheck: true` the gate type-checks the project,
  and nothing supplied the types it needs. `@types/node` was never declared, so
  `process.env` in `playwright.design.config.ts` and the design audit reported
  TS2591; and `import.meta.env` plus the `*.css` side-effect imports reported
  TS2339/TS2882 because `vite` is aliased to @voidzero-dev/vite-plus-core, whose
  package root ships no `client.d.ts` — so nothing referenced `vite/client`.
  Measured on a real project: 19 errors, 11 of them from the tooling's own files
  and 2 more from the config's own Vite+ blocks. The bundle now declares
  `@types/node` in the baseline devDependencies (template plus reconciler, so
  brownfield manifests get it too) and materializes `vite-env.d.ts`. On that
  project the count went 19 → 7 → 2, and both survivors live in `src/`, where the
  agent can actually work.

  The vendored `tests/design/design-audit.spec.ts` is also exempted from the
  application complexity and nesting budget. It is tooling the agent may not
  edit, so its only possible grading outcome was an error nobody could fix.

- **The quality gate could not pass: it failed on its own artifacts, and its own
  remedy made the tree untouchable.** Two mechanisms, both unrepairable from
  inside the loop, closed every exit.

  *The evidence it writes is not formatter-clean.* Every gate wrote its evidence
  with `JSON.stringify(data, null, 2)`, which does not terminate the file with a
  newline, and Oxfmt requires one. Concretely: `check-design-artifacts` wrote
  `design-artifacts.json` at 23:55, `check-quality-gate` ran `vp check` at 00:18
  and failed on that file, the agent is forbidden from editing evidence, and the
  gate rewrites it without the newline on the next run. A real run burned eleven
  hours and seven repair iterations on this and the abort message blamed the
  application code. All eight writers now terminate the payload with `\\n`, and
  `gate-integrity.test.ts` fails the suite if a new writer forgets.

  *The documented remedy is a trap.* `vp check --fix` — the flag
  `check-quality-gate.sh --fix` exists to run — reformats `.specify/**`, which
  `check-blast-radius.sh` treats as protected tooling. Fifteen protected files
  turned into a blast-radius violation the agent may not repair, tripping the
  circuit breaker. Without `--fix` the unformatted evidence failed
  `code_quality`; with it, the working tree became untouchable. Both directions
  are dead, so the formatter must read neither tree: the three `vite.config`
  templates now declare `lint.ignorePatterns` and `fmt.ignorePatterns` for
  `.specify/**`, `specs/**/evidence/**` and `specs/**/designs/**` — the last
  because it is the golden the visual gate compares the implementation against.

  `install.sh` must not rewrite an existing config, so it now names both config
  defects for brownfield projects: the missing `ignorePatterns`, and
  `defineConfig` imported from `vite`, whose `UserConfigExport` declares none of
  `lint`, `fmt`, `check`, `test` or `run` — with `lint.options.typeCheck` on,
  that config fails its own gate with TS2769. The React template imports from
  `vite-plus`, which does declare them.

- **The repair loop's own bookkeeping was committed into the project's history.**
  The managed `.specify/.gitignore` covers only `feature.json` and the extension
  overrides, so `.repair-loop/` and `.circuit-breaker-state` were fully
  committable — and `bootstrap-project-env.sh` runs `git add .specify` on every
  repair iteration. A real run (`4-vanilla-web`) left **six** identical
  `chore: baseline specify tooling snapshot` commits whose entire content was the
  guard's snapshot/window files. They are authored by `spec-kit bootstrap` and
  say nothing, so the project's `git log` became a log of this tooling. Closed at
  three levels: `repair-loop-guard.sh` now writes its own `.gitignore` inside
  `.specify/.repair-loop/`, so the state stays untracked even if nothing else
  ran; `install.sh` appends a managed block to `.specify/.gitignore` covering
  `.repair-loop/`, `.circuit-breaker-state`, `workflows/runs/` and
  `telemetry.jsonl`; and the bootstrap commit uses an explicit pathspec so state
  cannot be staged even when the ignore files are missing.

  The same mechanism could hide a real change: the baseline commit also stages
  pending edits to `.gitignore`, `AGENTS.md`, `playwright.design.config.ts` and
  `tests/design/`, so in that run a genuine behavioural edit
  (`reuseExistingServer: !process.env.CI` -> `false`) landed under a `chore:`
  message and became invisible to the diff-based gates. The README now documents
  both the repetition and that hazard.

- **The quality gate's evidence named the gate but not the violation.**
  `quality-gate.json` recorded `"failed_step": "code_quality"` and nothing else,
  while `abort_unrepaired` told the operator to "inspect the evidence below" — so
  the only way to learn what to fix was to re-run the gate by hand. The gate now
  tees `vp check` output to a log it owns and records a `failure` block in the
  evidence: `step`, `exit_code`, `output` (bounded tail) and `output_file`, which
  points at the untruncated `quality-gate.log` written alongside. `failure` is
  excluded from the `history.jsonl` state comparison on purpose — its content
  drifts on every run (paths, line numbers, counts) without the gate's state
  changing, so including it would append a history line per execution and
  destroy the append-only-on-change contract.

- **A commit was invisible to the stall detector, producing false "no progress"
  verdicts.** The progress fingerprint hashed `git status` plus `git diff HEAD`,
  and BOTH are empty once the agent commits its work. A window that ended in a
  commit therefore looked byte-identical to a window that did nothing: a real run
  reported `REPAIR LOOP STALLED` after a 13-minute window that had actually fixed
  the bundle and the contracts, and the loop stopped right after its most
  productive iteration. The fingerprint now includes the tip SHA
  (`git rev-parse HEAD`), so advancing history counts as progress while a window
  that only rewrote `specs/*/evidence/**` still does not. Reproduced before the
  fix with a repository, a snapshot, a real edit and a commit.

  The stall message now states exactly what is measured — tree change or new
  commit, evidence rewrites excluded — instead of asserting the agent "changed
  nothing", and the abort banner says the same.


- **An untagged checkbox is now written by a script, not by the agent.** "Tick
  only after the gate passes" was prose, so an agent that swept every box at the
  end was indistinguishable from one that verified each task — and in a real run
  that is exactly what happened, including a task asking for the final commit.
  `scripts/mark-task-done.sh --id=T001` is now the only legitimate writer of an
  untagged task: it requires `status: "passed"` in `quality-gate.json`, and it
  refuses a **stale** pass (`find -newer`: a green gate that predates your last
  edit proves nothing about your last edit). It records each tick in
  `evidence/task-ticks.jsonl`, so a hand-edited box has no audit record and is
  distinguishable from a verified one. It also refuses to touch a `[verify:*]`
  task, which belongs to `reconcile-task-ledger.sh`.

- **A missing script silently disabled gates.** `check-quality-gate.sh` skipped
  the environment check with a warning when `check-env-config.sh` was absent, and
  `check-contracts.sh` did the same for ghost classes — invisible inside a
  30-minute window and indistinguishable from a pass. The environment check is
  now a hard failure (exit 2, reinstall), and `scripts/check-bundle-preflight.sh`
  verifies the installed bundle is complete before any agent time is spent:
  every script the installer ships, executable where required, plus node. A
  broken install now fails in seconds with the exact remediation commands instead
  of burning repair windows on a problem no edit can fix. It degrades to a
  warning when the checker itself is absent, so a workflow newer than its scripts
  cannot deadlock.

- **`scripts/check-env-config.sh` was not executable** in the bundle source.
  `install.sh` chmods the installed copy, so no run was affected, but the source
  disagreed with its own installer.

- **The verdict gate now says what to do.** A rejecting audit listed its blocking
  reasons and stopped there; the missing/unparseable/invalid-verdict branches had
  no next step either. All four now name the file, the expected shape and the
  command to resume.


- **A finished feature could never be reported as finished.** The task-ledger rules
  formed a deadlock by construction. `check-tasks-complete.sh` fails on any
  unchecked box. Both the guardrails and the repair prompt forbade ticking a box
  unless `check-quality-gate.sh` exits 0. That gate runs formatting, types,
  complexity, architecture, env config, the **whole** test suite and the build, so
  mid-feature it cannot pass: later tasks are not written yet. A compliant agent
  therefore ticked **nothing**, and by the time the work was done nobody went back.
  The run ended with every task implemented and the ledger empty, which drove
  `gate_tasks` to fail, re-entered the repair loop, and spent windows on
  bookkeeping. Polish and verification tasks were the worst case: their content
  *is* the gates, so they were only markable after the gates passed — the exact
  opposite of the order the workflow demanded.

  The per-task rule stays (a red gate is still your progress signal, and ticking
  on a red gate is still a fatal violation), but it is now stated together with
  what it implies: mid-feature the gate is **expected** to be red, so on the first
  full-gate success the agent must reconcile the ledger in one pass, printing
  `task id -> justification` for each tick and leaving unjustifiable ones
  unchecked with a reason. Polish/verification tasks are ticked only when the gate
  they describe actually passed.

  The rule was duplicated across the workflow prompt and six templates, none of
  which said the crucial part; `tests/task-ledger-protocol.test.ts` now pins the
  whole protocol in all seven copies so one edit cannot desynchronize the rest.
  `check-tasks-complete.sh` also names the missing reconciliation in its failure
  output, which is where the agent actually reads it.

  `tasks.md` now has **two owners**, which is the actual fix. Untagged tasks are
  implementation work: the agent ticks them after the **scoped** gate
  (`check-quality-gate.sh --scope=<slice>`), which is the only form that can be
  green mid-feature. Tasks tagged `[verify:<gate>]` are not the agent's at all —
  `scripts/reconcile-task-ledger.sh` ticks and **un-ticks** them from the evidence
  that gate wrote (`status: "passed"`), so a checkbox cannot keep claiming a
  verification that has since regressed. It runs before `gate_tasks` and before
  `recheck_tasks`, because judging an unreconciled ledger is what made a finished
  feature report as incomplete. An unknown tag is a hard error: a typo would
  otherwise disable a check while looking like coverage. `skipped` evidence counts
  as not passed, and untagged tasks are never modified.

  `check-tasks-complete.sh` now reports pending work split by owner
  (`implementation: N, gate-derived: M`) and names the red gate when a `[verify:*]`
  task is unchecked, instead of sending the reader to write code that already
  exists. Unticking from a removed gate is a separate concern from the prompt-level
  reconciliation kept for untagged work: that path stays as the fallback for a
  finished feature whose ledger was never touched.

### Added

- **A documented recovery path for a failed run.** The README explained the
  self-healing loops but never what to do once one gave up, while
  `abort_unrepaired` printed commands (`check-blast-radius.sh --reset
  --source=human`, then `specify workflow resume`) that appeared nowhere in it.
  Two new sections cover it: *Reading a Failed Run* — including that
  `failure_recorded` is the circuit breaker counting a failure, **not** a failing
  gate, and that `regression_tests: unreached` with `tests_executed: 0` means the
  suite never ran — and *Recovering from an Aborted Run*, with the gate-to-
  evidence-to-re-run table and the stalled-loop caveat (the fingerprint excludes
  `.specify/**` and `specs/*/evidence/**` by design).

- **The visual gate actually compares the implementation against the design master.**
  It never did. The design phase forbids shipping binary screenshots and declares
  `designs/<screen-id>.html` the master — correctly, because that is what Stitch
  returns — but the audit spec required `designs/<screen-id>.png`, so every screen
  hit `if (!fs.existsSync(goldenImagePath)) continue;` and the "visual layout
  matches Stitch golden screenshot" test passed having asserted **nothing**. A
  green badge for a comparison that never ran.

  `scripts/render-design-goldens.mjs` now derives the golden from the HTML on
  every run: same browser, same viewport from the manifest, same
  `DETERMINISTIC_RENDER_CSS` as the spec, same target selector (degrading to the
  full page when a screen's `data-testid` only exists in the app), same masks,
  `scale: 'css'`. Verified byte-for-byte against Playwright's own expectation:
  a `toHaveScreenshot` run using the generated golden passes. The HTML stays the
  committed master; the PNGs land in `tests/design/__snapshots__/`, which is now
  git-ignored, because a generated artifact must not compete with the master for
  authority and a stale golden would hide the regression the gate exists for.

  `verify-stitch-design.sh --calibrate` renders the references, forces tolerance
  0 and prints the real per-screen ratio without failing, so the tolerance is
  chosen from measured data instead of an inherited `0.05`. The ratio is also
  overridable at runtime via `SPECIFY_DESIGN_TOLERANCE`. `updateSnapshots: 'none'`
  in the design config makes a missing golden a hard failure rather than silently
  adopting the implementation as the new baseline.

  Two honesty fixes fell out of it: calibration now distinguishes "no pixel diff"
  from "the comparison never ran" (a navigation error or missing snapshot used to
  read as a match), and the renderer's entrypoint guard realpaths both sides —
  invoked through the macOS `/tmp` symlink it exited 0 having done nothing while
  the gate printed "Rendering golden references..." and produced none.

- **Repair windows and breaker resets are now measurable.** A real run needed
  three hours of triage because the two numbers that mattered were never written
  down. First, no `repair_agent` step event was ever recorded, so a repair phase
  of nearly three hours had no attribution at all — the decision between "the
  window is too long" and "there are too many windows" could not be made.
  Second, a circuit-breaker reset was logged as a bare `status: "reset"` with no
  origin, and a workflow iteration, a human following the abort message and an
  agent retrying are all the same `check-blast-radius.sh --reset` in the same
  work tree. A run showing 31 resets against a budget of 5 could not be
  explained, and any explanation was guesswork.

  Now `repair-loop-guard.sh --snapshot` records when the window opened and
  `--assess` emits a `repair_window` event with the elapsed time, labelled
  `--step=repair_agent` or `--step=verdict_repair_agent` so the two loops stay
  distinct. It is measured inside the guard rather than read back from the
  engine, because the engine never emitted the step event. Emission is
  best-effort: it cannot change the stall verdict or the step's exit code, which
  the `do-while` condition reads. And `check-blast-radius.sh --reset` takes
  `--source=` (`workflow` | `human` | anything else, sanitized), recorded in the
  event's `details` and defaulting to `unspecified` — which is how an
  agent-driven reset becomes visible after the fact. The abort message now tells
  the operator to pass `--source=human`, so the three origins separate
  themselves. The guard's own state and telemetry are excluded from the progress
  fingerprint, otherwise a tracked `.specify/` would make the detector compare
  its own output and never fire.

  Behaviour is deliberately unchanged: nothing forbids a reset yet. Prohibiting
  it before measuring would remove the baseline this instrumentation exists to
  capture. Guarded by 6 new cases in `tests/repair-loop-guard.test.ts`, 2 in
  `tests/check-blast-radius.test.ts` and new assertions in
  `tests/workflow-schema.test.ts`.

- **The self-healing loops now stop when a repair window changes nothing.**
  `repair_gates` (3 × 30 min) and `repair_verdict` (2 × 45 min) could previously
  spend their full budget re-proving the same failure: a gate that is genuinely
  not repairable by the loop — the offending file sits inside the blast-radius
  protected set, the gate itself is buggy, or the agent stalls — reproduces the
  identical failure on every attempt. `scripts/repair-loop-guard.sh --snapshot`
  records a fingerprint of the working tree at the start of each iteration and
  `--assess` compares it at the end; a new `assess_repair_progress` /
  `assess_verdict_progress` shell step feeds that verdict into the `do-while`
  condition, so a no-op window ends the loop instead of consuming the remaining
  attempts. `specs/*/evidence/**` is excluded from the fingerprint because every
  gate run rewrites it with a fresh timestamp (counting it would make the guard
  dead code), while `specs/*/designs/**` is deliberately **not** excluded because
  generating the design artifacts is a legitimate repair. Outside a git work tree
  the guard always allows the loop to continue, so it can never be the reason a
  run is blocked. `abort_unrepaired` reports the stall and the resume
  instructions instead of claiming three attempts were exhausted.
  Guarded by `tests/repair-loop-guard.test.ts` (14 cases) and by new assertions in
  `tests/workflow-schema.test.ts`.

### Fixed

- **A profile-only gate failure lost its deterministic handling.** The Spec Kit
  expression engine (`specify_cli/workflows/expressions.py`) is a hand-rolled
  splitter, not a Python/Jinja parser: it splits on top-level ` or `, then ` and `,
  then comparisons, and it has **no grouping support whatsoever**. A bracketed
  sub-expression never reaches a comparison operator, so it falls through to
  identifier resolution and evaluates to `False` — silently. `repair_gates`,
  `repair_gates_loop` and `fail_after_repair` all wrapped their profile guards in
  `( )`, which made `(not inputs.has_ui and steps.gate_runtime_check…)` and
  `(inputs.has_ui and steps.gate_contracts_check…)` permanently false.

  Scope, precisely: because the always-on clauses (`quality`, `bundle`, `tasks`)
  are unparenthesised and still work, the repair window kept opening normally
  whenever any of them also failed — which is the usual mid-implementation state,
  and why the agent was still seen repairing design fidelity and contracts from
  inside the window. The defect only bit when the profile gate was the **only**
  failing one: `repair_gates` skipped the window, and `fail_after_repair` skipped
  the abort, so the run fell through to `verify`. That is an LLM auditor which
  re-runs `check-contracts.sh --require-ui` and `verify-stitch-design.sh
  --require-ui` and hard-fails without a `pass` verdict, so no red UI shipped —
  but the deterministic gate layer stopped aborting for exactly the two gates
  this bundle exists to guarantee, and its verdict was delegated to a
  probabilistic backstop. The conditions are now parenthesis-free and rely on the
  documented `and`-binds-tighter-than-`or` precedence, with a comment at each
  site explaining why brackets are forbidden.
  `tests/workflow-expressions.test.ts` now evaluates all three conditions against
  the real evaluator for every gate × profile × progress combination (and asserts
  no `condition` contains brackets), which is the check that would have caught
  this: `toContain`-style assertions on the raw YAML string cannot.
- **The Vite+ pins no longer install two Vite copies.** `templates/package.json.tmpl`
  aliased `vite` to `npm:@voidzero-dev/vite-plus-core@^1.3.0` while `vite-plus` floated
  on `^1.3.0`. Those two packages version independently: `vite-plus@^1.3.0` resolves to
  1.8.0 (which bundles core `8.3.8001`) while the core caret resolves to the legacy
  1.6.0, so `npm install` silently added **both**. `vp` then refuses to boot with
  `Expected @voidzero-dev/vite-plus-core@X, but found vite@Y`, and two Vite instances
  break runtime identity checks across plugins. Verified with `npm install --dry-run`:
  the old pins emit `add vite 8.3.8001` *and* `add vite 1.6.0`; the new pins emit one.
  The template now pins the exact core version, repeats the **identical** spec in
  `overrides.vite` (npm aborts with `EOVERRIDE` otherwise) and pins
  `overrides.vitest`, so dependencies and the bundled runner share one Vitest.
  `@vitejs/plugin-react` moves to `^6.3.0`, whose peer range (`vite ^8.0.0`) actually
  matches the bundled core. `tests/toolchain-pins.test.ts` guards every rule.
- **The `npx` fallback for `vp` could never work.** `check-quality-gate.sh` fell back
  to `npx vite-plus vp`, but `vite-plus` ships three bins (`vp`, `vpr`, `vpx`), so npx
  fails with `could not determine executable to run` — verified. Any machine without a
  global `vp` or `node_modules/.bin/vp` therefore aborted the gate with exit 2. It now
  uses `npx -p vite-plus vp`.
- **Provisioned `dev`/`build` scripts were wrong outside a Vite SPA.** Both
  `install.sh` and `bootstrap-project-env.sh` injected `dev: "vp dev"` and
  `build: "vp build"` whenever the scripts were missing, regardless of the runtime.
  `vp dev` always starts the built-in Vite dev server and `vp build` always runs the
  built-in Vite build, both ignoring `package.json`. For a Next/Nuxt/Astro/Remix/
  SvelteKit project that is a guaranteed failure. Framework detection is now resolved
  once (config file first, declared framework dependency as the fallback) and drives
  the scripts: `next dev`/`next build`, `nuxt dev`/`nuxt build`, and so on. The `api`
  profile gets `dev: "npm run dev:api"` plus `build: "vp pack src/main.ts"` (tsdown,
  the documented library/executable build) instead of the Vite app build. The previous
  `vp run dev:api || npm run dev:api` chain is gone: `||` re-runs the script after a
  real failure and masks the exit code.
- **The installer provisioned scripts without the packages they run.** Only the React
  starter manifest shipped dependencies, and the reconcile path never added any, so a
  project could end up with `dev: "vp dev"` and no `vite-plus` — the quality gate then
  died with `Neither Vite+ 'vp' command nor 'npx' was found`. `install.sh` and
  `bootstrap-project-env.sh` now add what the scripts need, reading every version from
  `templates/package.json.tmpl` (single source of truth): `vite-plus`, `typescript`,
  `tsx` on the `api` profile, `@shadcn/lint` + `@vitejs/plugin-react` wherever the
  provisioned `vite.config.ts` imports them, `vitest` (pinned) when the declared test
  script uses it, and a plain `vite` range is rewritten to the core alias in
  `devDependencies` (Vite is a build tool, not a runtime dependency). The reconcile is
  idempotent: a second run rewrites nothing.
- **The four reference examples were not installable.** `examples/*/package.json`
  declared only `"test": "vitest run"` with no dependencies, so `npm install` was a
  no-op and every gate failed at the first tool it needed. Each archetype now declares
  its own runtime and toolchain: React + `@vitejs/plugin-react` for the SPA, `next` for
  the full-stack example (which also makes framework detection correct from the
  manifest alone), `tsx` + `vp pack` for the API, and the shared Vite+ pins everywhere.
- **The manifest reconciler is no longer JavaScript embedded in bash.** Both
  `install.sh` and `bootstrap-project-env.sh` carried the same ~150-line Node
  program inside a single-quoted `NODE_PKG_SCRIPT='...'` heredoc, invoked with
  four positional arguments. A single apostrophe in a JS comment terminated the
  shell string (hit while writing this very change, caught by `bash -n`), the
  call sites were unreadable, and none of the logic could be unit-tested. It now
  lives in `scripts/reconcile-package-manifest.mjs`, with named flags, a pure
  exported `reconcile()` and a CLI, covered by
  `tests/reconcile-package-manifest.test.ts` (10 cases). The installer ships the
  module to `.specify/scripts/bash/` so the per-task bootstrap resolves it next
  to itself.
  Two silent failures were found and fixed while extracting it: the entrypoint
  guard compared `path.resolve(argv[1])` against `import.meta.url`, which does
  not follow symlinks, so any symlinked checkout or `/tmp` invocation skipped
  reconciliation without a word (now `realpathSync` on both sides, with a
  symlink regression test); and an unparseable `package.json` used to be
  swallowed, now it is reported as an explicit warning.
- **The bundler-agnostic `vite.config.ts` did not parse.** Its header comment
  documented the absent UI boundary as `` `src/**/ui` ``, and the `**/` inside a
  `/** ... */` block comment closed it early. Every `vp` command on the `api` and
  `fullstack` profiles therefore died with
  `failed to load config from vite.config.ts` — before lint, types or tests ran.
  Reworded, plus `tests/template-config-syntax.test.ts` now parses every
  `vite.config*.ts.tmpl` with the TypeScript compiler and rejects a glob inside a
  comment. Verified end to end on the API profile: `vp pack src/main.ts` emits
  `dist/main.mjs`, which Node imports.
- **Starting from scratch ignored `--profile`.** With no `package.json`, the
  installer copied `templates/package.json.tmpl` — a React manifest — and skipped
  reconciliation entirely, so `--profile=api` produced an agnostic `vite.config.ts`
  next to `dev: "vp dev"`, `build: "vp build"`, React dependencies, Playwright and
  no `tsx`. `vp dev` starts the Vite dev server (it looks for a nonexistent
  `index.html`) and `vp build` builds a web app. The seed is now passed to the
  reconciler in `--seed` mode, which may retarget the scripts and prune the React
  surface (`react`, `react-dom`, `@types/react*`, `@vitejs/plugin-react`,
  `@shadcn/lint`) for any non-`react` profile, plus Playwright when the profile has
  no visual gate. Verified: empty directory + `--profile=api` now yields
  `dev:api`, `npm run dev:api`, `vp pack src/main.ts`, `tsx` and zero React.
- **A React seed survived a later framework change.** The reconciler refused to
  touch any script that already existed, but `vp dev` there was written by the
  bundle, not by a human. A script still holding a bundle default (`vp dev`,
  `vp build`, `npm run dev:api`, `vp pack …`, `vp test`) is now retargeted when the
  detected technology changes, and reported as
  `~ script dev "vp dev" -> "next dev" (bundle default, technology changed)`.
  Anything else is still untouchable. This is the common path for this bundle:
  install first, agent scaffolds Next/Nuxt afterwards.
- **`bootstrap-project-env.sh` no longer reports a cheerful "Nothing to do" from
  the wrong directory.** `ROOT` defaults to `$PWD`, so launching it from outside
  the project silently bootstrapped nothing. It now warns when `ROOT` has neither a
  `package.json` nor a `.specify/` directory.
- **`--profile=fullstack` seeded a React config after pruning React.** With no
  framework detected yet, the config selection fell through to the React template
  while the seed had just removed `@vitejs/plugin-react` and `@shadcn/lint` — a
  config importing packages that no longer exist. `fullstack` now always receives
  the agnostic config, which is what the README already promised.
- **`--profile` is documented.** It existed only in `install.sh --help`; the README
  now has an installer-options table and a "Starting from scratch" matrix showing
  the scripts, React surface and config each profile receives.
- **The vanilla profile no longer gets a React configuration.** `install.sh`
  provisioned `vite.config.ts.tmpl` for every non-framework Vite project, so a plain
  HTML/CSS/JS project imported `@vitejs/plugin-react` and enabled the shadcn component
  contract — two dependencies and a lint contract it never uses. The new
  `templates/vite.config.vanilla.ts.tmpl` keeps `typeCheck`, the complexity limits and
  the Clean Architecture boundaries, and is exported as a plain object so `vp check`
  still loads when `node_modules/` is absent. The reconcile step now adds
  `@vitejs/plugin-react` / `@shadcn/lint` only to the `react` profile. Verified end to
  end on `examples/4-vanilla-web`: 81 packages instead of 97, `vp v1.8.0`, `vp check`
  green after `--fix`.
- **The installer no longer plants `.npmrc` with `legacy-peer-deps=true`.** That flag
  is not a Vite+ requirement. It was compensating for `@vitejs/plugin-react@4`, whose
  peer range (`vite ^4 || ^5 || ^6`) could not match a core aliased to 8.x. With the
  aligned alias, `plugin-react@6` and the `vitest` pin, a freshly provisioned manifest
  resolves with **zero ERESOLVE** without it — verified by a real `npm install`
  (97 packages, `vp v1.8.0`, a single `@voidzero-dev/vite-plus-core@8.3.8001`).
  Writing that flag into every project also silenced genuine conflicts that deserve a
  human's attention; a brownfield tree that really conflicts should fail loudly and
  opt in per run with `npm install --legacy-peer-deps`.
- **Bootstrap and installer now guarantee baseline `package.json` scripts.**
  When running in a project with an existing `package.json` that lacked standard
  scripts (`dev`, `build`, `test`, `check-quality`, `verify-design`), the quality
  gates previously failed with missing script errors (e.g. Playwright failing to launch
  local dev server, or bundle check failing to build). `bootstrap-project-env.sh` and
  `install.sh` now safely inject missing baseline scripts and required UI devDependencies
  (`@playwright/test`, `@axe-core/playwright`) without overwriting user-defined scripts.
- **Untracked `.specify/` tooling files no longer trip blast radius violations.**
  When the bundle was installed into a repository that already had commits, untracked
  tooling assets (`.specify/scripts/**`, `extensions.yml`, `memory/`, `templates/`) were
  reported as unauthorized scope modifications by `check-blast-radius.sh`.
  `bootstrap-project-env.sh` now commits untracked tooling into a baseline snapshot
  commit (`chore: baseline specify tooling snapshot`) so diff-based gates start clean.
- **Repair loop resiliency and sandbox safety for telemetry logs.**
  `workflows/viteplus-stitch/workflow.yml` now runs `bootstrap-project-env.sh` during
  the `reset_breaker` phase of `repair_gates_loop`. The `repair_agent` prompt was hardened
  to direct agents to inspect telemetry via terminal (`emit-telemetry.sh --summary`) rather
  than attempting `read_file` on git-ignored `.specify/telemetry.jsonl` or run logs.
- **Reference example `examples/2-react-vite` now ships full starter dependencies.**
  `examples/2-react-vite/package.json` was upgraded from a bare skeleton to declare its
  full React, Vite+, and Playwright dependency tree and scripts.

- **The Regression Gate no longer misreads colourised or progress-aware test
  reports.** `count_executed_tests` matched `^[[:space:]]*Tests` against the raw
  log, so a colourised summary (`\033[2m      Tests \033[22m 15 passed (15)`) or a
  line glued to the previous one by a bare `\r` produced no match and the gate
  failed with *"could not determine how many tests were executed"* even though
  the suite ran and passed. The log is now ANSI-stripped and `\r`-normalised
  before counting, with an unanchored fallback and `node --test` (`# pass N`)
  support. The fail-closed contract is unchanged: an unparseable report still
  fails, it just stops failing for reports that were perfectly parseable.
- **The Regression Gate picks the right runner for API-only profiles.**
  `vite-plus` in `package.json` is now the criterion for using the built-in
  `vp test --run`, superseding the 2.0.0 heuristic that keyed the built-in on the
  absence of a framework config. A declared `test` script wins otherwise
  (`vp run test`, or `npm test --` without vp), and `vite.config.ts` is only a
  last-resort fallback.
  Previously the installer-provisioned `vite.config.ts` made every project look
  like a Vite app, so a plain `vite`/`vitest` API (the `has_ui=false` profile)
  was graded with `vp test`, which warns *"This project does not use vite-plus"*
  and is not the project's contract. Test runs also export `CI=1`, so a `"test":
  "vp test"` script (watch mode) can no longer hang the gate.

## [2.0.0] - 2026-11-24

### Changed — BREAKING

- **Non-UI features must declare a runtime contract.** With `has_ui=false`,
  `gate_runtime` runs `check-dev-entrypoint.sh --require-contract` and the run
  fails when `specs/<feature>/runtime.json` is missing. Domain/CLI features keep
  working by declaring `{"kind":"none","reason":"..."}`; they are not silently
  skipped anymore, they are recorded as `skipped` with their reason.
- **`templates/env.config.ts.tmpl` is now dual-runtime.** It used to read only
  `import.meta.env` (Vite/browser), which is `undefined` under Node, so a non-UI
  feature booting with `tsx src/main.ts` crashed on its first env read. It now
  reads the Vite surface and the Node surface behind explicit guards and
  normalises both into one typed object. Projects that copied the old template
  into an API must merge the Node branch (`globalThis.process?.env`).
- **The quality gates delegate to the declared scripts.** `vp build`, `vp test`
  and `vp dev` are Vite+ built-ins: they run the built-in Vite/Vitest commands and
  ignore `package.json`. Following the Vite+ rule (*check `package.json` and
  `vite.config.ts`, use `vp run <name>` when the project defines a script*), the
  Build Gate and the bundle-budget gate now use `vp run build` when a `build`
  script exists, and the Regression Gate uses `vp run test` when the project is not
  a Vite app. Previously a Next/Nuxt/Astro project was graded with `vite build`.

### Added

- `check-dev-entrypoint.sh` + `gate_runtime`: a non-UI feature must now prove its
  runtime actually starts and serves HTTP. The gate reads the feature's
  `specs/<feature>/runtime.json`, starts the declared command itself, probes the
  declared port and readiness path, and fails unless it gets a 2xx. A manual
  `tsx src/main.ts` that no contract declares is a red gate, not a workaround.
  Template: `.specify/templates/runtime.json.tmpl`.
- `gate_runtime` is wired into `repair_gates` (3 attempts) and `recheck_runtime`,
  and re-executed by the independent auditor (`AUDITOR.md`).
- `templates/vite.config.agnostic.ts.tmpl`: the installer now detects
  `next`/`nuxt`/`astro`/`remix`/`svelte` config files and provisions a Vite+ config
  without the React plugin, shadcn rules or UI layer boundaries. It is a plain
  object export so it loads without a local `vite-plus` install.
- Full-stack framework dev servers are valid runtimes: `next dev`, `nuxt dev`,
  `astro dev`, `remix dev`, `svelte-kit dev` and `vp run dev` are accepted when the
  readiness path is specific (`/api/health`), because those frameworks serve their
  own endpoints from the same dev server.

### Fixed

- `has_ui=false` no longer silently inherits the frontend `dev` script. Before
  this change a backend feature could pass every gate while `npm run dev` still
  booted Vite on 5173 and the API only lived behind a manual `tsx src/main.ts`.
  The workflow now instructs the agent to declare the API entrypoint as a NEW
  script (`dev:api`, `start:api`) and to record the contract in `runtime.json`,
  because `has_ui` describes the FEATURE, not the project: React, Vite and the
  project's own `dev` script stay untouched.
- The runtime gate requires an explicit `port` in `runtime.json` and never
  regex-guesses it from the typed env module: parsing `PORT` lines out of source
  code matched the `65535` of a validation message and probed the wrong port.
  Drift between `runtime.json` and `src/config/env.ts` now surfaces as a failed
  probe instead of a silent wrong-port success.
- `templates/playwright.design.config.ts.tmpl` hardcoded `localhost:5173` and
  `vp dev || npm run dev`. It now derives the port from `PLAYWRIGHT_TEST_BASE_URL`,
  then `PLAYWRIGHT_PORT`, then `PORT`, and launches `vp run dev || npm run dev`, so
  a Next/Nuxt/Astro app is audited on its real port.
- A project that merely *owns* a `vite.config.ts` is no longer assumed to run
  Vitest: the installer provisions that file for non-Vite frameworks too, so the
  Regression Gate keys the built-in `vp test` on the absence of a framework config
  instead. Otherwise a Next + Jest project would have run Vitest after installing.
- `bootstrap_env_early` now runs first, right after `guardrails`, instead of
  before `tasks`: until the project owns its repository every diff-based gate
  audits an ancestor repository, so waiting until mid-run left spec/plan/design
  exposed. The baseline commit uses `--allow-empty`, guaranteeing a `HEAD` for
  `git diff HEAD` even when nothing is staged.
- Each repair iteration now resets the circuit breaker before the agent runs, so
  attempt 3 is not consumed by `CIRCUIT BREAKER TRIPPED` and a resumed run does not
  start blocked. The breaker still stops runaway loops inside a task.
- The baseline commit no longer includes `.specify/workflows/runs/` or
  `.specify/telemetry.jsonl`: `state.json` stores the stdout/stderr of every
  prompt/command step, so the snapshot could commit agent transcripts.
- `has_ui=true` with `enable_stitch=false` skipped `generate-designs` entirely
  (its condition was `has_ui and enable_stitch`), so `critique-design` ran on
  nothing and the `--require-ui` gates failed with no artifacts. The step now
  runs for every UI feature and, without Stitch, generates local wireframes +
  `tokens.css` + `routes-manifest.json` + fixtures, which the workflow already
  allowed as fallback but never requested.
- The starter `package.json` did not declare `@axe-core/playwright`, so the WCAG
  test silently degraded to a DOM scan that does not check contrast. It now ships
  (`^4.14.0`) alongside `@playwright/test`.
- The starter `package.json` did not declare `@playwright/test`, so the visual gate
  could only run by letting `npx` fetch it. The dependency now ships with the
  template (`^1.65.1`); existing projects need `npm i -D @playwright/test` plus
  `npx playwright install --with-deps chromium`.
- The visual audit compared raw `tokens.css` declarations against DOM computed
  values, so any token alias (`--layout-gutter: var(--space-6)` -> `2rem`) could
  never match and the only way to pass was de-referencing the design source.
  `parseDesignTokens` now resolves `var()` chains (including fallbacks and cyclic
  guards) exactly like the browser.
- Telemetry provenance lied twice: `state.json` stores `step_config.model`
  verbatim when the resolved value is empty, so `"{{ inputs.model }}"` was
  recorded as a model name (now reported as `integration-default`, or `none` for
  shell steps), and roles were invisible because the run snapshot is written by
  `yaml.safe_dump` (`prompt: 'ROLE: ...'` / escaped newlines), which a
  line-oriented parser cannot read. Roles are now matched by character offset.
- `--summary` shows a `ROLE` column; `--state=<path>` implies `--import-state`.
- Scoped runs rejected the canonical env module: `check-env-config.sh` mandates
  `src/config/env.ts`, while `check-blast-radius.sh --scope` only exempted
  `src/shared` and `src/common`. Shared app-shell paths (`src/config`, `src/styles`,
  `src/main.*`, `src/App.*`, `src/index.*`) are now exempt, so the two gates no
  longer contradict each other.
- Untracked directories were reported by `git status` as a single collapsed entry
  (`?? src/features/`) and flagged as out-of-slice; both gates now scan with
  `--untracked-files=all`.
- The `vite.config.ts` template shipped `@vitejs/plugin-react` as a dependency but
  never registered it, so React Fast Refresh was dead. The plugin is now wired
  (`plugins: [react()]`) and the installer provisions `vite.config.ts` when the
  project has none (never overwriting an existing one).
- `bootstrap_env` only ran after `implement`, so per-task hooks could audit an
  ancestor repository during implementation. A new `bootstrap_env_early` step runs
  it before `tasks`.
- `install.sh` only injected hooks into an `extensions.yml` that had no gate
  hooks at all, so upgraded projects silently missed newly introduced hooks
  (`project-bootstrap`, `tasks-completion-gate`). Missing hooks are now inserted
  under their existing section, without duplicating YAML keys.
- `generate-designs` crashed mid-run with `unknown filter 'replace'` for features
  importing an existing Stitch project. The workflow expression engine only
  registers `default`, `join`, `map`, `contains` and `from_json`; project-ID
  normalization is now an instruction to the agent instead of a non-existent
  filter. A new suite (`tests/workflow-expressions.test.ts`) rejects unsupported
  filters statically and renders every workflow template with the real Spec Kit
  evaluator.

### Changed

- Telemetry provenance schema: `agent` is the integration process (`pi`, `claude`,
  `antigravity`), `model` is the AI model, and `subagent` is now the **assigned
  role/persona** (previously it held the integration). The `role` field is gone,
  `--agent` was added and `--role` is an alias of `--subagent`. Update any consumer
  that read `subagent` as the integration.
- **Gate integrity: a green signal is no longer accepted as proof.** A workflow
  previously completed with zero tests, a scaffold-only implementation and ghost
  UI selectors, because several gates were green by construction.
- `check-quality-gate.sh` now counts executed tests. Zero tests (or an
  unparseable report) fail the gate; `--allow-no-tests` is an explicit human
  opt-in that records `regression_tests: skipped`. `--passWithNoTests` is gone.
- `check-quality-gate.sh` and `check-blast-radius.sh` resolve the project root and
  refuse to run when `git rev-parse --show-toplevel` points at an ancestor
  repository (the `$HOME` trap). All git scans are scoped to the project root.
- `check-contracts.sh`: `--require-ui` implies `--check-orphans` and cross-checks
  every manifest selector against `src/`; ghost selectors fail the gate.
- `verify-stitch-design.sh`: `--tokens-only` is rejected together with
  `--require-ui`, writes `stitch-design-tokens.json` (never `stitch-design.json`)
  and marks `full_visual_verification: false`. The Playwright config/spec
  templates are resolved with their `.tmpl` suffix and fail with an actionable
  error instead of a confusing "no tests found".
- Evidence is append-only on state changes: each gate writes `<gate>.json` with
  the latest snapshot and appends to `<gate>.history.jsonl` only when the
  outcome changes (timestamp/`previous_status` excluded), so repeated identical
  runs no longer duplicate entries. Run frequency stays in `.specify/telemetry.jsonl`.
- The previous `auto_repair` loop only looked at quality/bundle, ran once, and its
  recheck steps swallowed exit codes with `|| true`, so its condition could never
  be true. Replaced by the loops above, whose rechecks propagate real exit codes.

### Added

- Shell gate events inherit the project default provenance instead of a bare
  `none`: the integration chosen at initialization (`.specify/integration.json`)
  and the concrete model recorded by the active run, falling back to
  `integration-default`. Explicit flags still win, and imported `step_execution`
  rows keep their exact values (shell/if steps remain `none`).
- `check-design-artifacts.sh` + `design_artifacts` step: a deterministic gate right
  after `generate-designs`. A prompt could "complete" without writing screens,
  `tokens.css` or the manifest, and the failure only appeared after implementation.
  It now fails in seconds with the exact missing list (`tokens.css`, `no_tokens`,
  `screens_html`, `routes-manifest.json:invalid`, missing fixtures).
- Telemetry provenance: every `.specify/telemetry.jsonl` record now carries the
  workflow `step`, the AI `model`, and the `subagent` (integration process) that
  executed it, with an explicit `none` when a field does not apply.
- `emit-telemetry.sh --import-state[=<path>]` folds every workflow step from the
  active run's `state.json` into the telemetry log as `step_execution` events,
  enriched with the step's `ROLE:` line (from the run's `workflow.yml` snapshot)
  and per-step durations from `log.jsonl`. Imports are idempotent (upsert).
- `telemetry_sync` workflow step imports the full run and prints the summary at
  the end of the lifecycle; gate-failure summaries import as well.
- `check-tasks-complete.sh`: completion gate for the `tasks.md` ledger, wired as
  the `gate_tasks` workflow step.
- `check-verification-verdict.sh`: machine verdict gate. The `verify` prompt must
  now write `evidence/verification.json`, and the `gate_verdict` step fails the
  workflow on `reject`, malformed or missing verdicts.
- Installer materializes `playwright.design.config.ts` and
  `design-audit.spec.ts` from their `.tmpl` sources and warns when the project is
  not its own git repository.
- `bootstrap-project-env.sh` + `bootstrap_env` workflow step: deterministic
  `git init` with an ignored-dependency baseline commit, and idempotent
  Playwright/design-audit template materialization. Several gate failures were
  never application bugs.
- **Bounded self-healing loops**: `repair_gates` (`do-while`, 3 attempts) covers
  every deterministic gate (quality, bundle, contracts, visual, tasks) and
  re-runs them after the repair agent; `abort_unrepaired` stops the run when the
  loop is exhausted. `repair_verdict` (2 attempts) handles a rejecting audit by
  repairing the reported reasons and triggering a full re-audit.
- `gate_verdict_final` is a hard shell step (no `continue_on_error`) so the
  workflow can no longer report success with a rejecting verdict.
- `templates/auditor.md` (installed as `.specify/workflows/viteplus-stitch/AUDITOR.md`)
  holds the audit checklist and verdict contract; the `verify` prompt references
  it, so the retry audit cannot drift from the first one.

### Changed

- `emit-telemetry.sh --summary` now prints `TIMESTAMP | STEP | MODEL | SUBAGENT |
  STATUS | DURATION | EXIT` and lists every imported workflow step, not only the
  gates that emitted an event. `--step`, `--role`, `--model` and `--subagent`
  flags (plus `SPECIFY_*` env fallbacks) attribute ad-hoc events.

## [1.2.0] - 2026-11-20

### Added

- Blast radius gate with anti-loop circuit breaker (`check-blast-radius.sh`):
  protected tooling files and out-of-slice edits are rejected.
- Automated regression test execution inside `check-quality-gate.sh`, narrowed to
  the feature slice when one is active.
- Spec quality and completeness audit step, plus unattended gate flow.
- Application build/compilation gate, deferred to `after_implement`.
- End-to-end scope propagation through the lifecycle via `--scope` /
  `SPECIFY_SCOPE` (workflow input, hooks, gates, regression tests).
- Multi-stack style detection (Tailwind, UnoCSS, Panda CSS, Vanilla Extract, CSS
  Modules, CSS-in-JS) with closed-circuit Tailwind wiring validation.
- Brownfield bundle budgets: `.bundle-budget.json` config, `BUNDLE_*` environment
  variables, `--baseline-total-kb`, `--strict`, and legacy chunk exemptions.
- `--css-dir` in `check-ghost-classes.sh` (repeatable or comma-separated) to point
  the stylesheet declaration pool at custom roots.
- GitHub Actions CI running the full suite on every push, pull request and manual
  dispatch, on Node 20 and 22.
- `CHANGELOG.md`, and `bundle.yml` as the single source of truth for the version.

### Changed

- **Default strictness is now lower in two places** — pass `--strict`, or omit
  `--scope`, to get the previous behavior:
  - Gates run with `--scope` now audit only that slice, including the env-config
    guard, ghost-class scanning, and the `after_implement` final gate.
  - The total bundle budget is grandfathered when `dist/` already exceeds it and no
    baseline is recorded (a loud warning is printed instead of a failure).
- The ghost-class CSS declaration pool is project-wide by default, so narrowing
  `--src-dir` no longer turns globally declared classes into false positives.
- The installer resolves `bundle.version` from `bundle.yml` and reports it, so a
  release bump is a one-file change.
- Templates standardized on the native Vite+ `vp` toolchain.

### Fixed

- Scope leaks: the env-config gate and the ghost-class gate ignored `--scope` and
  scanned the whole `src/`, producing false positives in brownfield projects.
- `--css-dir` was documented in `check-ghost-classes.sh` but never parsed.
- `requires.mcp` no longer demands the Stitch MCP server, so `specify bundle
  install` succeeds on any machine; Stitch stays opt-in via `enable_stitch`.
- The release artifact no longer ships the development workspace. `specify bundle
  build` only excludes `.git`, `__pycache__` and `.DS_Store`, so building in place
  produced a 17 MB ZIP with 1261 `node_modules` files; `scripts/build-release.sh`
  now stages the shipped allow-list first (22 files, ~55 KB) and CI guards it.
- `@shadcn/lint` is wired as an oxlint `jsPlugins` string specifier, and test files
  are exempt from `max-lines-per-function`.

### Upgrading from 1.1.0

No consumer code changes are required. Review the two default relaxations above if
your pipelines relied on `--scope` auditing the whole repository or on the total
bundle budget failing unconditionally:

```bash
# previous strict behavior
bash .specify/scripts/bash/check-quality-gate.sh          # no --scope
bash .specify/scripts/bash/check-bundle-budget.sh --strict
```

## [1.1.0] - 2026-11-09

### Added

- Impeccable UI craft lifecycle integrated into the workflow: critique, harden,
  animate, and audit stages with design review gates.
- Guardrails step and constitution section forbidding agents from weakening gates,
  lint rules, or tests to make a failing check pass.
- Installer support for specific GitHub releases (`--release=<tag>`) and locally
  downloaded release archives (`--zip=<path>`), plus automatic asset download.

### Changed

- Lifecycle hooks reorganized into `after_task` and `after_implement`, with visual
  verification made deterministic and portable across platforms (Git Bash/WSL).

## [1.0.0] - 2026-10-20

### Added

- Initial public release: Vite+ (`vp`) unified quality gate, Clean Architecture
  boundary enforcement, typed environment config guard, Stitch token and visual
  verification, contract and ghost-class gates, and the phased SDD workflow.
