# Standalone Quality Gates & Utilities CLI Reference

 Spec Kit invokes these scripts automatically via workflow steps and `.specify/extensions.yml` hooks (`after_tasks`, `after_implement`). Every script in `.specify/scripts/bash/` can also be executed directly in your terminal or CI/CD pipeline.

Back to [README.md](../README.md) · See also: [Architecture & Profiles](./architecture-and-profiles.md) · [Operations & Troubleshooting](./operations-and-troubleshooting.md)

---

## v3 Gate Architecture Overview

1. **Zero-Dependency Native ESM Core (`.mjs` + `.sh` wrappers)**: Every Node-backed gate and utility is implemented as a testable, zero-dependency ESM module (`scripts/*.mjs`) sharing `scripts/gate-shared.mjs`, fronted by a thin POSIX `.sh` wrapper so existing hooks and CI scripts keep identical CLI contracts.
2. **Anti-Tampering Tree-Fingerprint Cache (`.specify/.gate-cache/`)**: Heavy gates (`check-quality-gate`, `check-bundle-budget`, `check-contracts`, `verify-stitch-design`) compute a SHA-256 fingerprint over `HEAD` + git status + content hashes of modified/untracked files + normalized CLI/env inputs. A cache hit is honoured **only** when both `.specify/.gate-cache/<gate>.json` matches the current tree fingerprint **and** `specs/<feature>/evidence/<gate>.json` exists on disk with `status: "passed"`. Pass `--no-cache` or export `SPECIFY_NO_GATE_CACHE=1` to force full re-execution (`--fix`, `--calibrate`, `--dry-run`, and `--reset-breaker` always bypass cache).
3. **Deterministic Active Feature Pinning**: All feature-aware scripts resolve `specs/<feature>` from `--feature-dir=<path>`, `FEATURE_DIR` / `SPECIFY_FEATURE_DIR`, `.specify/.active-feature` (written by `pin-feature.sh`), git branch matching, or single-directory `specs/`. If multiple `specs/*` directories exist without a pin, gates fail fast with **`exit 2`** instead of guessing lexicographically.

---

## 1. `check-quality-gate.sh` (Core Deterministic Gate)

Runs blast-radius & circuit-breaker checks, anti-tampering scan, formatting (Oxfmt), linting & Clean Architecture boundaries (Oxlint), TypeScript strict typecheck, direct-env guard, regression test suite (**0 executed tests = failure**), and compilation.

- **Mechanical formatting auto-repair**: Prose (`*.md`) and `package.json` are excluded from `vp check`. When source files fail *only* on formatting, the gate formats them via `vp fmt` and re-verifies automatically (never running `vp check --fix`, which would mask lint findings).

```bash
bash .specify/scripts/bash/check-quality-gate.sh
bash .specify/scripts/bash/check-quality-gate.sh --scope=src/features/billing
bash .specify/scripts/bash/check-quality-gate.sh --fix
bash .specify/scripts/bash/check-quality-gate.sh --no-cache
bash .specify/scripts/bash/check-quality-gate.sh --skip-build
bash .specify/scripts/bash/check-quality-gate.sh --dry-run
bash .specify/scripts/bash/check-quality-gate.sh --reset-breaker
# Human-only overrides (never permitted to autonomous agents):
#   --skip-tests  --allow-no-tests  --allow-foreign-git
```

## 2. `check-contracts.sh` (Route & Component Contract Gate)

Validates `routes-manifest.json`, fixture existence, orphan components (`--check-orphans`), Atomic Design one-component-per-file (`--check-atomic`), and invokes `check-ghost-classes.sh`. With `--require-ui`, also verifies that every selector declared in `routes-manifest.json` (`[data-testid="..."]`, `#id`, `.class`, tag) exists in `src/`.

```bash
bash .specify/scripts/bash/check-contracts.sh --require-ui
bash .specify/scripts/bash/check-contracts.sh --manifest=specs/001-habits/designs/routes-manifest.json --scope=src/features/habits
bash .specify/scripts/bash/check-contracts.sh --require-ui --no-cache
```

## 3. `check-dev-entrypoint.sh` (Runtime Entrypoint Gate — Non-UI Features)

Reads `specs/<feature>/runtime.json`, boots the declared HTTP command in an isolated process group, probes `http://127.0.0.1:<port><readiness>` with `--noproxy '*'` until HTTP 2xx or timeout, terminates the process group, and writes `evidence/runtime-entrypoint.json`.

```bash
bash .specify/scripts/bash/check-dev-entrypoint.sh --require-contract
bash .specify/scripts/bash/check-dev-entrypoint.sh --feature-dir=specs/001-auth --port=4000 --path=/health
bash .specify/scripts/bash/check-dev-entrypoint.sh --dry-run
```

## 4. `check-ghost-classes.sh` (Ghost Classes & Style-Engine Gate)

Scans JSX/TSX/DOM code for CSS class names and verifies every class is declared in project stylesheets (`src/**/*.css`, `tokens.css`). Auto-detects dynamic/scoped engines (`tailwind`, `unocss`, `panda`, `vanilla-extract`, `css-modules`, `styled-components`, `emotion`, `stylex`) and skips static checks unless `--force` or `--style-engine=css` is passed.

```bash
bash .specify/scripts/bash/check-ghost-classes.sh
bash .specify/scripts/bash/check-ghost-classes.sh --src-dir=src/features/dialog --css-dir=src/styles,specs
bash .specify/scripts/bash/check-ghost-classes.sh --force
```

## 5. `verify-stitch-design.sh` (Stitch Token & Visual Regression Gate)

1. Verifies the `designs/` content seal recorded by `check-design-artifacts.sh` (`design-seal.sh`) so an agent cannot pass visual tests by editing `designs/<screen>.html` mid-repair.
2. Renders deterministic golden PNGs on demand from `designs/<screen>.html` into git-ignored `tests/design/__snapshots__/` via `render-design-goldens.mjs`.
3. Checks that the target dev-server port (`PLAYWRIGHT_PORT` / `PORT` / framework default) is free (**`exit 2`** if occupied, preventing Playwright from grading a stale server) and exports `NO_PROXY=localhost,127.0.0.1`.
4. Runs Playwright (`design-audit.spec.ts`) to assert `:root` computed CSS variables match `tokens.css`, seeds `fixtures` (HTTP) and `storage.localStorage` (client persistence), applies `defaults` / per-screen `tolerance` & `maskSelectors`, and verifies layout dimensions and pixel fidelity.

> **Note on `has_ui` vs `enable_stitch`:** Only `has_ui=false` skips UI design and visual gates. When `has_ui=true` and `enable_stitch=false`, the workflow still generates self-contained local wireframe HTMLs, `tokens.css`, and `routes-manifest.json`, and `verify-stitch-design.sh --require-ui` enforces them identically.

```bash
bash .specify/scripts/bash/verify-stitch-design.sh --require-ui
bash .specify/scripts/bash/verify-stitch-design.sh --feature-dir=specs/001-habits --calibrate
bash .specify/scripts/bash/verify-stitch-design.sh --tokens-only   # structural check only; incompatible with --require-ui
bash .specify/scripts/bash/verify-stitch-design.sh --require-ui --no-cache
```

## 6. `check-bundle-budget.sh` (Production Bundle Size Gate)

Runs the production build and checks emitted assets (`dist/`, `.next/static`, `.output/public`, `.svelte-kit/output/client`, `build/`, `out/`) against per-chunk (`250 KB` default) and total (`1000 KB` default) budgets. Fails if a declared JS/TS app entry emitted zero JS assets, and supports brownfield baseline grandfathering (`.bundle-budget.json`, `--baseline-total-kb`, `BUNDLE_IGNORE_CHUNKS`).

```bash
bash .specify/scripts/bash/check-bundle-budget.sh
bash .specify/scripts/bash/check-bundle-budget.sh --max-chunk-kb=180 --max-total-kb=800 --strict
bash .specify/scripts/bash/check-bundle-budget.sh --baseline-total-kb=1450
bash .specify/scripts/bash/check-bundle-budget.sh --no-cache
```

## 7. `check-env-config.sh` (Centralized Environment Guard)

Blocks direct `process.env` or `import.meta.env` reads outside `src/config/env.ts` (supports repeatable `--path=<dir>` for multi-directory scopes).

```bash
bash .specify/scripts/bash/check-env-config.sh --env-config=src/config/env.ts --path=src/features/auth
```

## 8. `check-blast-radius.sh` (Scope & Circuit Breaker Guard)

Enforces `PROTECTED_PATTERNS`, comma-separated `--scope` boundaries, project git ownership (blocking ancestor `$HOME` repos), and the consecutive-failure circuit breaker (`.specify/.circuit-breaker-state`, default max `3`).

```bash
bash .specify/scripts/bash/check-blast-radius.sh --check-scope --scope="src/features/pricing,src/app/pricing"
bash .specify/scripts/bash/check-blast-radius.sh --check-breaker
bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human
```

## 9. `bootstrap-project-env.sh` (Deterministic Project Bootstrap)

Idempotently initializes `.git` + `.gitignore` (ignoring `node_modules/`, `dist/`, `tests/design/__snapshots__/`, and all machine-local `.specify/` runtime/cache/pin files), records baseline commits, reconciles `package.json`, formats protected gate configs with `vp fmt`, and materializes profile-tailored `AGENTS.md` + Playwright design assets.

```bash
bash .specify/scripts/bash/bootstrap-project-env.sh --profile=react --has-ui=true
bash .specify/scripts/bash/bootstrap-project-env.sh --root=. --designs-dir=specs/001-habits/designs
```

## 10. `check-design-artifacts.sh` & `design-seal.sh` (Design Master Gate & Seal)

Runs immediately after `generate-designs` to verify `tokens.css`, `routes-manifest.json`, fixtures, and `<screen>.html` exist, then computes and records the canonical SHA-256 seal of `designs/` (excluding `DESIGN_CRITIQUE.md`) into `evidence/design-artifacts.json`.

```bash
bash .specify/scripts/bash/check-design-artifacts.sh --feature-dir=specs/001-habits
bash .specify/scripts/bash/design-seal.sh --verify --feature-dir=specs/001-habits
```

## 11. `check-tasks-complete.sh`, `mark-task-done.sh` & `reconcile-task-ledger.sh` (Task Ledger)

- **Implementation tasks (untagged)**: Ticked exclusively via `mark-task-done.sh --id=T001`, which requires a fresh green `quality-gate.json` postdating the last source edit and appends an audit entry to `evidence/task-ticks.jsonl`.
- **Verification tasks (`[verify:quality|contracts|design|bundle|runtime]`)**: Derived automatically from gate evidence by `reconcile-task-ledger.sh`.
- **`check-tasks-complete.sh`**: Fails while any task in `tasks.md` remains unchecked, reporting pending counts by owner (`implementation` vs `gate-derived`).

```bash
bash .specify/scripts/bash/mark-task-done.sh --id=T001
bash .specify/scripts/bash/reconcile-task-ledger.sh --feature-dir=specs/001-habits
bash .specify/scripts/bash/check-tasks-complete.sh --feature-dir=specs/001-habits
```

## 12. `check-verification-verdict.sh` (Machine Verdict Gate)

Fails the workflow unless `specs/<feature>/evidence/verification.json` exists and carries `"verdict": "pass"`.

```bash
bash .specify/scripts/bash/check-verification-verdict.sh --feature-dir=specs/001-habits
```

## 13. `pin-feature.sh` (Deterministic Feature Pinning)

Snapshots pre-existing `specs/*` directories before `speckit.specify` (`--snapshot-before-specify`) and pins the active feature directory into `.specify/.active-feature` (`--pin`), rejecting ambiguous multi-feature repositories with `exit 2` unless `--feature-dir=specs/<slug>` is supplied.

```bash
bash .specify/scripts/bash/pin-feature.sh --pin --feature-dir=specs/002-billing
```

## 14. `build-repair-brief.sh` (Evidence-Driven Repair Brief)

Reads `specs/<feature>/evidence/*.json` before `repair_agent` runs and emits a compact, targeted Markdown brief containing **only** failing gates, truncated error tails, unchecked task owners, and playbook rules relevant to the broken checks.

```bash
bash .specify/scripts/bash/build-repair-brief.sh --feature-dir=specs/001-habits --has-ui=true --scope=src/features/habits
```

## 15. `check-bundle-preflight.sh` (Install-Completeness Check)

Verifies before any LLM step runs that every shipped script, `.mjs` module, template, and auditor protocol is present and executable in `.specify/`.

```bash
bash .specify/scripts/bash/check-bundle-preflight.sh
```

## 16. `emit-telemetry.sh` (Structured Telemetry & Provenance)

Appends JSONL events to `.specify/telemetry.jsonl` and imports workflow run state (`--import-state`) and formatted execution summaries (`--summary`).

```bash
bash .specify/scripts/bash/emit-telemetry.sh --import-state --summary
```
