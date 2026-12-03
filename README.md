<div align="center">

![Vite+ & Stitch Quality Workflow for Spec Kit](./assets/banner.svg)

</div>

# Vite+ & Stitch Quality Workflow for Spec Kit

Deterministic Spec-Driven Development (SDD) workflow bundle for high-fidelity web applications and backend services, powered by **Vite+ (`vp`)**, **Clean Architecture vertical slices**, **Google Stitch MCP**, **Impeccable UI craft**, and **anti-tampering machine quality gates**.

## 🚀 30-Second Quickstart

Run inside any repository initialized with Spec Kit (`specify init`):

```bash
# 1. Install the workflow bundle (pin --profile when starting from an empty repo)
curl -fsSL https://raw.githubusercontent.com/victor-aunon/speckit-viteplus-stitch-bundle/main/scripts/install.sh \
  | bash -s -- --release=v3.0.1 --profile=react

# 2. Launch the workflow
specify workflow run viteplus-stitch \
  -i spec="Create a Daily Habit & Streak Tracker with weekly analytics" \
  -i scope="src/features/habits"
```

---

## Key Capabilities

- ⚡ **Zero-Dependency Native ESM Gate Core (v3)**: All 16 Node-backed quality gates, manifest reconcilers, and workflow utilities run as native `.mjs` modules (`scripts/*.mjs` + `gate-shared.mjs`) behind backwards-compatible `.sh` CLI wrappers.
- 🗂️ **Anti-Tampering Tree-Fingerprint Gate Cache**: Heavy gates (`check-quality-gate`, `check-bundle-budget`, `check-contracts`, `verify-stitch-design`) skip redundant re-runs during repair loops when the working-tree SHA-256 fingerprint is unchanged **and** `evidence/<gate>.json` is verified on disk (`--no-cache` / `SPECIFY_NO_GATE_CACHE=1` to bypass).
- 📌 **Deterministic Feature Pinning (`pin-feature.sh`)**: Pins the active `specs/<feature>` directory into `.specify/.active-feature` at workflow start and rejects ambiguous multi-feature repositories with `exit 2` instead of guessing lexicographically.
- 🩹 **Evidence-Driven Self-Healing (`build-repair-brief.sh`)**: Bounded `repair_gates` (3 attempts) and `repair_verdict` (2 attempts) loops feed repair agents a compact, dynamically synthesized brief containing only failing checks, log tails, and targeted playbooks — guarded by working-tree stall detection (`repair-loop-guard.sh`).
- 🏛️ **Clean Architecture & Scoped Governance**: Enforces unidirectional layer boundaries (`domain` → `application` → `infrastructure` / `ui`), typed centralized environment config (`src/config/env.ts`), Atomic Design (1 component per file), Ghost Classes scanning, and comma-separated `--scope` isolation for brownfield and hybrid full-stack apps.
- 🎨 **Google Stitch MCP + Resilient Wireframe Fallback**: Generates or imports (`stitch_project_id`) HTML design masters, `tokens.css`, and `routes-manifest.json`, deriving deterministic Playwright golden snapshots on demand from sealed HTML masters (`render-design-goldens.mjs` + `design-seal.sh`).
- 🧪 **Runtime Entrypoint Gate (`has_ui: false`)**: Backend features declare `specs/<feature>/runtime.json` (`kind: "http" | "none"`); `check-dev-entrypoint.sh` boots the server in its own process group and probes its readiness endpoint for HTTP 2xx.
- 🤖 **Multi-Agent Hybrid Orchestration**: Pair high-reasoning planners/auditors (`gemini`, `claude`) with fast implementation runners (`pi`, `haiku`) via `integration` + `implement_integration`, backed by structured `.specify/telemetry.jsonl` provenance.

---

## Prerequisites

1. **Spec Kit CLI (`>=0.8.5`)**: `which specify`
2. **Node.js (`>=20`)** & **Vite+ (`vp`)**: `curl -fsSL https://vite.plus | bash`
3. **Git**: Required at the project root (`bootstrap_env_early` runs `git init` + baseline commit automatically when absent).
4. **Playwright Chromium** *(for `has_ui=true` features)*: `npx playwright install --with-deps chromium`
5. **Google Stitch MCP** *(optional)*: Not listed under `requires.mcp`, so `specify bundle install` and `install.sh` work anywhere. Without Stitch (or with `-i enable_stitch=false`), UI runs produce and validate self-contained local HTML wireframes.

---

## Installation

Run from the root of your target project:

```bash
# Option A: Install a tagged release (Recommended)
curl -fsSL https://raw.githubusercontent.com/victor-aunon/speckit-viteplus-stitch-bundle/main/scripts/install.sh \
  | bash -s -- --release=v3.0.1 --profile=react

# Option B: Install from a downloaded release .zip
curl -fsSL https://raw.githubusercontent.com/victor-aunon/speckit-viteplus-stitch-bundle/main/scripts/install.sh \
  | bash -s -- --zip=./viteplus-stitch-3.0.1.zip --profile=react

# Option C: Install latest from main (or test a branch with --branch=<ref>)
curl -fsSL https://raw.githubusercontent.com/victor-aunon/speckit-viteplus-stitch-bundle/main/scripts/install.sh \
  | bash -s -- --profile=react
```

> **Note on `specify bundle install`:** Use `install.sh` to install directly into `.specify/` without requiring a remote Spec Kit catalog; if published to a catalog, `specify bundle install` is also supported.

### Installer Options

| Flag | Description |
|---|---|
| `--target-dir=<path>` | Target project root (default: current directory `.`). |
| `--profile=<profile>` | `react` \| `vanilla` \| `api` \| `fullstack`. Pin explicitly on empty/greenfield directories; auto-detected otherwise. |
| `--release=<tag>` | Install from a specific GitHub Release tag (e.g. `v3.0.1`). |
| `--branch=<branch>` | Install from a specific GitHub branch when piped via `curl ... \| bash -s --` (default: `main`; also reads `SPECIFY_BUNDLE_BRANCH`). |
| `--zip=<path>` | Install from a local `viteplus-stitch-<version>.zip` release archive. |
| `--allow-toolchain-downgrade` | Move `vite` back to the bundle pin even if the project already runs a newer `@voidzero-dev/vite-plus-core`. |
| `--help` | Print installer usage. |

### What Gets Installed

| Path | Purpose |
|---|---|
| `.specify/workflows/viteplus-stitch/workflow.yml` | Full SDD lifecycle definition, gates, and self-healing loops. |
| `.specify/workflows/viteplus-stitch/{AUDITOR.md,GUARDRAILS.md}` | Independent QC verification protocol and non-negotiable guardrails. |
| `.specify/extensions.yml` | `after_tasks` and `after_implement` hooks enforcing quality and ledger gates. |
| `.specify/scripts/bash/*.{sh,mjs}` | Native `.mjs` gate core (`gate-shared.mjs`) + `.sh` CLI wrappers (`check-quality-gate`, `check-contracts`, `verify-stitch-design`, `check-bundle-budget`, `check-dev-entrypoint`, `check-env-config`, `check-ghost-classes`, `check-blast-radius`, `bootstrap-project-env`, `pin-feature`, `build-repair-brief`, `mark-task-done`, `reconcile-task-ledger`, `check-tasks-complete`, `check-design-artifacts`, `design-seal`, `check-verification-verdict`, `check-bundle-preflight`, `repair-loop-guard`, `reopen-repair`, `watch-run`, `emit-telemetry`). |
| `.specify/templates/*` | Profile-tailored `AGENTS.*.md`, `vite.config.*.ts`, `playwright.design.config.ts`, `design-audit.spec.ts`, `env.config.ts`, `routes-manifest.json`, and `runtime.json` templates. |
| `.specify/memory/constitution.md` & `AGENTS.md` | Appends idempotent Quality Gate Integrity, Evidence Integrity, and Impeccable rules. |

---

## Workflow Lifecycle Overview

```text
[ guardrails ] ──► [ bootstrap_env_early + preflight ] ──► [ 1. specify ] ──► [ pin_feature ]
                                                                                    │
      ┌─────────────────────────────────────────────────────────────────────────────┘
      ▼
[ 2. audit-spec ] ──► ( review-spec ) ──► [ 3. plan ]
                                              │
                      ┌───────────────────────┴───────────────────────┐
                      ▼ (has_ui = true)                               ▼ (has_ui = false)
            [ 4. generate-designs ]                                   │
            (local wireframes → Stitch MCP upgrade + seal)            │
                      │                                               │
                      ▼                                               │
            [ 5. critique-design ] ──► ( review-design )              │
                      │                                               │
                      └───────────────────────┬───────────────────────┘
                                              ▼
                              [ 6. tasks ] ──► [ 7. implement ]
                                              │ (implement_progress stall guard)
                                              ▼
                              [ 8. Imperative Shell Gates ]
                              quality · bundle · runtime/contracts+visual · tasks
                                              │
                              ┌───────────────┴───────────────┐
                              ▼ (any gate red)                ▼ (all exit 0)
                    [ 9. repair_gates (max 3) ]               │
                    build_repair_brief → repair_agent         │
                    → cached gate rechecks + stall guard      │
                              └───────────────┬───────────────┘
                                              ▼
                              [ 10. verify (AUDITOR.md) ]
                              re-executes gates → verification.json
                              (+ repair_verdict loop, max 2)
                                              │
                                              ▼
                              [ gate_verdict_final ] (hard exit 1 unless "pass")
```

---

## Workflow CLI Inputs

Pass inputs to `specify workflow run viteplus-stitch` with `-i <key>=<value>`:

| Input | Type | Default | Required | Description |
|---|:---:|:---:|:---:|---|
| **`spec`** | `string` | — | **Yes** | Feature specification prompt describing what to build. |
| **`scope`** | `string` | `""` | No | Comma-separated slice path(s), e.g. `src/features/habits` or `src/features/pricing,src/app/pricing`. |
| **`feature_dir`** | `string` | `""` | No | Explicit `specs/<feature>` path (required only when `skip_specify=true` in a repo with multiple `specs/*` folders). |
| **`skip_specify`** | `boolean` | `false` | No | Skip `speckit.specify` and audit an existing `specs/<feature>/spec.md`. |
| **`has_ui`** | `boolean` | `true` | No | `true`: runs UI design, Impeccable craft, route contracts, and Playwright visual gates. `false`: skips UI phases and enforces `specs/<feature>/runtime.json` via `gate_runtime`. |
| **`enable_stitch`** | `boolean` | `true` | No | When `has_ui=true`: `true` upgrades local wireframes via Google Stitch MCP; `false` produces self-contained local HTML wireframes directly (all UI gates still run). |
| **`stitch_project_id`** | `string` | `""` | No | Existing Stitch Studio project ID (imports screens via `list_screens` + `download_file` instead of generating from scratch). |
| **`auto_continue`** | `boolean` | `false` | No | `true`: unattended mode (bypasses interactive `review-spec`, `review-design`, and phase pauses). |
| **`integration`** | `string` | `"auto"` | No | Primary agent CLI for spec, architecture, design, and verification (`gemini`, `claude`, `pi`, `copilot`, `auto`). |
| **`implement_integration`** | `string` | `""` | No | Optional dedicated agent CLI for `implement` (e.g. `pi`), defaulting to `integration`. |
| **`model`** | `string` | `""` | No | Primary model override for architecture/audit steps (empty = integration default). |
| **`implement_model`** | `string` | `""` | No | Optional fast model override for `implement` (empty = `model`). |

---

## Reference Architecture Examples

Four clean, end-to-end verified starter archetypes live under [`examples/`](./examples/README.md). **Always copy an example outside this repository before running it** (`cp -R examples/2-react-vite /tmp/2-react-vite && cd /tmp/2-react-vite`):

| Archetype | Profile | UI Mode | Scope | Starter Folder |
|---|---|:---:|---|---|
| **1. API Service** | `--profile=api` | `has_ui=false` | `src/features/auth` | [`examples/1-api-service/`](./examples/1-api-service/) |
| **2. React + Vite+ SPA** | `--profile=react` | `has_ui=true` | `src/features/habits` | [`examples/2-react-vite/`](./examples/2-react-vite/) |
| **3. Next.js App Router** | `--profile=fullstack` | `has_ui=true` | `src/features/pricing,src/app/pricing` | [`examples/3-nextjs-app/`](./examples/3-nextjs-app/) |
| **4. Zero-Framework Vanilla** | `--profile=vanilla` | `has_ui=true` | `src/features/dialog` | [`examples/4-vanilla-web/`](./examples/4-vanilla-web/) |

---

## Documentation Guides

Detailed operational and architectural documentation is split into focused guides:

| Document | Contents |
|---|---|
| [**Architecture, Profiles, Toolchains & Scoping**](./docs/architecture-and-profiles.md) | Repository Profile vs. Feature Scope, `has_ui=false` `runtime.json` contract, Vite+ exact toolchain pins & upgrades, Next.js/Nuxt/Astro support, brownfield `--scope` & `SHARED_SCOPE_PATTERNS`, Impeccable matrix, and Guardrails. |
| [**Standalone Quality Gates & CLI Reference**](./docs/gates-cli-reference.md) | Native `.mjs` architecture, `.specify/.gate-cache/` anti-tampering cache (`--no-cache`), deterministic `pin-feature` resolution, and CLI flags/examples for all 16 gates and utilities. |
| [**Operations, Self-Healing & Troubleshooting**](./docs/operations-and-troubleshooting.md) | Bounded `repair_gates` / `repair_verdict` loops, reading `evidence/*.json`, recovering aborted runs, reopening completed runs (`reopen-repair.sh`), `watch-run.sh` timeout supervision, and headless CLI / Stitch MCP configuration (`agy`, `pi`). |
| [**Reference Examples Guide**](./examples/README.md) | How to copy, install, and run each of the 4 starter archetypes. |
| [**Changelog**](./CHANGELOG.md) | Release history, architectural rationale, and regression postmortems. |

---

## Local Development & CI

The bundle ships with **42 Vitest suites (475+ tests)** covering every `.mjs`/`.sh` gate, the installer, toolchain pin alignment, workflow expression evaluation, task-ledger sync, and starter example contracts.

```bash
npm ci                 # Install dev dependencies
npm test               # Run all 42 Vitest suites
npm run test:watch     # Watch mode
npm run build-release  # Stage shipped bundle files and build viteplus-stitch-<version>.zip
```

`scripts/build-release.sh` stages an explicit allow-list (`bundle.yml`, `README.md`, `package.json`, `workflows/`, `scripts/`, `templates/`, `extensions/`) so `node_modules/` and `tests/` never enter the distributable `.zip` (<100 KB, enforced under 1 MB by `.github/workflows/ci.yml` on Node 20 and 22).
