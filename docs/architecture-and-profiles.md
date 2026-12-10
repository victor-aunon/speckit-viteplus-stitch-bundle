# Architecture, Profiles, Toolchains & Scoping

This guide covers how `viteplus-stitch` separates **repository-level architecture** from **feature-level scope**, manages Vite+ toolchain version pins, supports non-Vite full-stack frameworks, and governs brownfield scoping.

Back to [README.md](../README.md) · See also: [Gates CLI Reference](./gates-cli-reference.md) · [Operations & Troubleshooting](./operations-and-troubleshooting.md)

---

## 1. Repository Profile vs. Feature Scope

A core architectural invariant of this bundle is the separation between **Repository Profile** (what kind of application lives in the repository) and **Feature Scope** (what the current specification builds):

| Architectural Level | Scope & Authority | Handled By | Examples |
|---|---|---|---|
| **Repository Profile** | Delivery platform, framework, and application-wide lifecycle (`react`, `fullstack`, `api`, `vanilla`). | `install.sh` & `bootstrap-project-env.sh` | Primary `dev` script (`next dev`, `vp dev`), production build (`vp build`, `next build`, `vp pack`), test runner, `AGENTS.md` profile. |
| **Feature Scope** | Target business slice and UI surface of the active specification (`has_ui=true` or `has_ui=false`). | Agent Implementer (`speckit.implement`) | Vertical slice code under `src/features/<slice>`, domain models, API routes, or UI components. |
| **Feature Runtime Bridge** | When a non-UI feature introduces an HTTP entrypoint inside an existing UI repository. | `specs/<feature>/runtime.json` | Exposing `"dev:api": "tsx watch src/main.ts"` without mutating the app's primary `"dev": "vp dev"`. |
| **Feature Runtime Kind** | Whether a non-UI feature starts a long-lived process (`http` vs `none`). | `runtime.json` + manifest reconciler | A pure domain library gets no `dev`/`dev:api` (and no `tsx`); `install.sh` and `bootstrap-project-env.sh` read `runtime.json` before writing either. |

### Profile Seeding Matrix (Greenfield Repositories)

When starting from scratch (no `package.json` or freshly seeded from `templates/package.json.tmpl`), the installer and reconciler shape scripts, dependencies, `vite.config.ts`, and `AGENTS.md` to match `--profile`:

| Profile | Scripts Provisioned | UI & Testing Dependencies | `vite.config.ts` Template |
|---|---|---|---|
| `react` (default fallback) | `dev: vp dev`, `build: vp build`, `test: vp test` | React, `@vitejs/plugin-react`, `@shadcn/lint`, Testing Library, Playwright | `vite.config.ts.tmpl` (React plugin) |
| `vanilla` | `dev: vp dev`, `build: vp build`, `test: vp test` | React & shadcn **pruned**; Playwright + JSDOM kept | `vite.config.vanilla.ts.tmpl` (plain object) |
| `api` | `build: vp pack src/main.ts`, `test: vp test` (`dev`/`dev:api` added only when `runtime.json` declares `kind: "http"`) | React, shadcn & Playwright **pruned**; `tsx` added when `kind: "http"` | `vite.config.agnostic.ts.tmpl` (plain object) |
| `fullstack` | `<framework> dev` / `<framework> build` once detected (e.g. `next dev`, `next build`) | Preserves framework bundler; Playwright kept when `has_ui=true` | `vite.config.agnostic.ts.tmpl` (plain object) |

User-authored scripts in `package.json` are **never** overwritten; only bundle-owned defaults are retargeted when the detected framework changes.

---

## 2. Non-UI Features (`has_ui: false`) — The Runtime Contract

`has_ui` describes **this feature**, not the repository. Running a backend, domain, or CLI feature inside a React/Next repository keeps React, `vite.config.ts`, and the project's primary `dev` script intact while replacing UI gates with `gate_runtime`.

Every non-UI feature declares its runtime contract in `specs/<feature>/runtime.json` (starting from `.specify/templates/runtime.json.tmpl`):

```json
{ "kind": "http", "command": "npm run dev:api", "port": 3000, "readiness": "/health" }
```

Or, for pure domain/library features that start no server:

```json
{ "kind": "none", "reason": "domain-only JWT verification library, no HTTP entrypoint" }
```

### Runtime Rules Enforced by `check-dev-entrypoint.sh`

1. **Port already listening is `exit 2`, never a pass.** Grading a pre-existing server certifies nothing.
2. **Vite built-ins (`vp dev`, `vite`, `vp preview`) are rejected as HTTP runtimes.** Built-ins always launch Vite's frontend dev server and ignore `package.json` scripts ([Vite+ run guide](https://viteplus.dev/guide/run)). Full-stack framework dev servers (`next dev`, `nuxt dev`, `astro dev`, `remix dev`, `svelte-kit dev`, `vp run dev`) are accepted.
3. **`readiness: "/"` is rejected on dev-server runtimes.** Frontend dev servers return HTTP 200 on `/` regardless of API health; declare a specific route such as `/health` or `/api/health`.
4. **`kind: "none"` requires a non-empty `reason`** and forbids dead scripts (`dev:api` pointing at a missing `src/main.ts`, or leftover `dev: "vp dev"` in a headless repo with no `index.html`/JSX).
5. **Ports come from `src/config/env.ts`.** `runtime.json`, `spec.md`, `quickstart.md`, and `src/config/env.ts` must agree. The shipped `.specify/templates/env.config.ts.tmpl` safely reads both `import.meta.env` (Vite/browser) and `globalThis.process?.env` (Node/API).

---

## 3. Vite+ Toolchain Pins & Upgrading

Vite+ ships as two coupled packages that must move in lockstep:
- `vite-plus` (the `vp` CLI and bundled Oxlint/Oxfmt/Vitest/Rolldown toolchain)
- `@voidzero-dev/vite-plus-core` (the Vite engine aliased under `"vite"`)

`templates/package.json.tmpl` is the single source of truth for these pins (`tests/toolchain-pins.test.ts` enforces alignment across templates and all `examples/*/package.json`):

```json
{
  "devDependencies": {
    "vite": "npm:@voidzero-dev/vite-plus-core@8.3.8001",
    "vite-plus": "1.8.0"
  },
  "overrides": {
    "vite": "npm:@voidzero-dev/vite-plus-core@8.3.8001",
    "vitest": "5.1.1"
  }
}
```

- **`devDependencies.vite` and `overrides.vite` must match byte-for-byte** (npm aborts with `EOVERRIDE` if they diverge).
- **Exact versions only (no `^` or `~`)** on `vite`, `vite-plus`, and `overrides.vitest` to prevent split Vite/Vitest instances.
- **Import test helpers from `'vite-plus/test'`**: `vite-plus` bundles the test runner (`describe`, `it`, `test`, `expect`, `vi`), so `vitest` is not installed in `devDependencies` unless a legacy script invokes `vitest` directly; `overrides.vitest` remains pinned so transitive dependencies never pull a second Vitest copy.

### Upgrading Existing Projects

- **Caret dependencies (`typescript`, `@playwright/test`, `@vitejs/plugin-react`, etc.)** belong to you; the reconciler only seeds missing ones and never overwrites versions you chose.
- **Newer Vite+ cores are preserved by default.** Re-running `install.sh` will not downgrade a project already running a newer `@voidzero-dev/vite-plus-core`. If you keep a newer core, align `vite` and `overrides.vitest` with:
  ```bash
  vp toolchain vite-plus-core
  vp toolchain vitest
  ```
- To intentionally revert a project back to the bundle's exact pin, pass `--allow-toolchain-downgrade`:
  ```bash
  bash scripts/install.sh --target-dir=<project> --allow-toolchain-downgrade
  ```

---

## 4. Non-Vite Full-Stack Frameworks (Next.js, Nuxt, Astro, Remix, SvelteKit)

Vite+ acts as the unified **lint/format/typecheck/test toolchain** (`vite.config.ts`) even when bundling and routing belong to Next.js, Nuxt, Astro, Remix, or SvelteKit:

1. **Delegation via `vp run <script>`**: Gates run `vp run build` (invoking `next build`, etc.), the declared `test` script with `CI=1`, and `vp run dev || npm run dev` for Playwright visual verification.
2. **Bundler-agnostic `vite.config.ts`**: When a framework config (`next.config.*`, `nuxt.config.*`, etc.) is detected, the installer provisions `vite.config.agnostic.ts.tmpl` as a plain object (no `@vitejs/plugin-react`, no `@shadcn/lint`, full Clean Architecture & complexity rules, and `test.exclude` covering `.next/**`, `tests/design/**`, `tests/e2e/**`, `.specify/**`).
3. **Framework-aware Playwright & Bundle Gates**:
   - `playwright.design.config.ts` auto-detects framework ports (Next/Nuxt `3000`, Astro `4321`, Vite `5173`, overridable via `PLAYWRIGHT_PORT` / `PORT`).
   - `check-bundle-budget.sh` inspects `.next/static`, `.output/public`, `.svelte-kit/output/client`, `build`, `out`, or `dist`.
4. **Hybrid Clean Architecture Scope**: Full-stack slices combine domain/application/ui modules under `src/features/<slice>` with thin framework route entrypoints under `src/app/<route>` or root `app/<route>`. Pass a comma-separated scope:
   ```bash
   # Next.js with src/app/
   -i scope="src/features/pricing,src/app/pricing"

   # Next.js with root app/
   -i scope="src/features/pricing,app/pricing"
   ```

---

## 5. Greenfield & Brownfield Scoping

Every gate supports two execution modes:

| Mode | Behavior |
|---|---|
| **Unscoped** (`scope=""`) | Audits `src/` (and root `app/` / `pages/` when present). Recommended for greenfield repositories and full-repo certification. |
| **Scoped** (`--scope=src/features/<slice>[,src/app/<route>\|app/<route>]`) | Constrains blast-radius checks, direct-env scans, ghost-class JSX scans, orphan/atomic checks, and single-slice test filtering to the declared paths so legacy brownfield debt outside the slice never blocks delivery. |

### Shared Scope Paths (`SHARED_SCOPE_PATTERNS`)

Scoped runs always allow legitimate shared and app-shell paths defined in `scripts/gate-shared.mjs`:
- Cross-cutting modules & config: `src/core/*`, `src/shared/*`, `src/common/*`, `src/config/*`, `src/styles/*`
- Vite entrypoints: `src/main.*`, `src/App.*`, `src/index.*`
- Next.js App Router shell: `src/app/layout.*`, `src/app/page.*`, `src/app/globals.css`, `app/layout.*`, `app/page.*`, `app/globals.css`

Scope narrows *where* the gates look, never *what must be proven*: zero executed tests, ghost selectors, tampered configs, or unchecked tasks still fail in scoped mode.

---

## 6. Impeccable UI Craft Lifecycle (`has_ui: true`)

| Stage | Workflow Step | Focus | Output Artifact |
|---|:---:|---|---|
| **`impeccable critique`** | `critique-design` | Visual hierarchy, WCAG AA contrast, typography rhythm, cognitive load. | `specs/<feature>/designs/DESIGN_CRITIQUE.md` |
| **`impeccable harden`** | `tasks` + `implement` | Loading skeletons (zero CLS), empty states with CTAs, error boundaries, input recovery. | Component tests & UI slice |
| **`impeccable animate`** | `implement` | GPU-safe transitions (`transform`, `opacity`) + mandatory `@media (prefers-reduced-motion: reduce)`. | Stylesheets & UI components |
| **`impeccable audit`** | `verify` | WCAG 2.1 AA contrast, keyboard `:focus-visible`, 44×44px touch targets, responsive viewports (360px / 1440px). | `VERIFICATION_REPORT.md` & `verification.json` |

---

## 7. Quality Gate Integrity (Human-Owned Guardrails)

Three layers (`guardrails` workflow step, `.specify/memory/constitution.md`, and root `AGENTS.md`) + `check-blast-radius.sh` + `check-quality-gate.sh` anti-tampering enforce that autonomous agents **may never modify or weaken**:
- `vite.config.ts`, `vitest.config.ts`, `playwright.design.config.ts`, `tests/design/**`
- `.specify/scripts/**`, `.specify/workflows/**`, `.specify/extensions.yml`, `.specify/memory/**`, `.specify/templates/**`
- Lint/complexity/boundary rules, `.prettierignore`/`.gitignore` wildcards hiding `src/`, or inline suppressions (`eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-expect-error`, `.skip` / `.only`).
