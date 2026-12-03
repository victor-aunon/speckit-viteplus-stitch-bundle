# Operations, Self-Healing & Troubleshooting Guide

This guide covers how the workflow self-heals gate and audit failures, how to read machine evidence on an aborted run, how to supervise unattended runs across prompt timeouts, and how to configure headless agent permissions and Google Stitch MCP.

Back to [README.md](../README.md) · See also: [Architecture & Profiles](./architecture-and-profiles.md) · [Gates CLI Reference](./gates-cli-reference.md)

---

## 1. Bounded Self-Healing Architecture

Deterministic setup issues (`git init`, baseline commits, package reconciliation, Playwright config materialization, protected-config `vp fmt`) are handled without an LLM by `bootstrap-project-env.sh`. Real application defects are handled by two bounded repair loops:

1. **`repair_gates` (`do-while`, up to 3 attempts)**:
   - Resets the circuit breaker (`--reset --source=workflow`), snapshots the working tree (`repair-loop-guard.sh --snapshot`), generates a **dynamic evidence-driven repair brief** (`build-repair-brief.sh`) containing only the failing gates' diagnostics and playbooks, and dispatches `repair_agent`.
   - Re-runs every deterministic gate (with tree-fingerprint caching skipping unchanged green gates) and checks working-tree progress (`repair-loop-guard.sh --assess`).
   - If a repair window leaves the working tree byte-identical (`[REPAIR LOOP STALLED]`), the loop stops immediately instead of wasting remaining attempts.
2. **`repair_verdict` (`do-while`, up to 2 attempts)**:
   - Triggered when the independent auditor (`AUDITOR.md`) writes `"verdict": "reject"` in `evidence/verification.json`.
   - Dispatches `verdict_repair_agent` with the blocking `reasons`, then runs a fresh full re-audit (`verify_retry`). `gate_verdict_final` hard-fails the run unless `verification.json` ends with `"verdict": "pass"`.

> **Workflow expression syntax note:** When editing `condition:` expressions in `workflow.yml`, **never use parentheses**. Spec Kit's expression evaluator splits flat `or` then `and` chains without grouping support (`a or b and c` means `a or (b and c)`). `tests/workflow-expressions.test.ts` guards every condition in the workflow.

---

## 2. Reading a Failed Run

When a run stops at `abort_unrepaired`, always inspect `specs/<feature>/evidence/*.json` rather than guessing from console scrollback:

| Gate | Evidence File (`specs/<feature>/evidence/`) | Manual Reproduction Command |
|---|---|---|
| Quality Gate | `quality-gate.json` (+ `quality-gate.log` on failure) | `bash .specify/scripts/bash/check-quality-gate.sh --fix` |
| Bundle Budget | `bundle-budget.json` | `bash .specify/scripts/bash/check-bundle-budget.sh` |
| Route & Component Contracts | `contracts.json` | `bash .specify/scripts/bash/check-contracts.sh --require-ui` |
| Stitch Tokens & Visuals | `stitch-design.json` | `bash .specify/scripts/bash/verify-stitch-design.sh --require-ui` |
| Runtime Entrypoint (`has_ui=false`) | `runtime-entrypoint.json` | `bash .specify/scripts/bash/check-dev-entrypoint.sh --require-contract` |
| Task Completion Ledger | `tasks.json` | `bash .specify/scripts/bash/check-tasks-complete.sh` |
| Design Master Artifacts | `design-artifacts.json` | `bash .specify/scripts/bash/check-design-artifacts.sh` |
| Final Independent Verdict | `verification.json` | `bash .specify/scripts/bash/check-verification-verdict.sh` |

Key rules when reading diagnostics:
- **Ordered `checks` in `quality-gate.json`**: The first entry marked `failed` stopped the gate; subsequent entries marked `unreached` (`regression_tests: "unreached"`, `tests_executed: 0`) simply have not run yet.
- **`failure_recorded` in `.specify/telemetry.jsonl`**: Indicates the circuit breaker incremented its counter, not which sub-check failed. Inspect `evidence/*.json` for the authoritative verdict, and run `bash .specify/scripts/bash/emit-telemetry.sh --import-state --summary` for step durations and agent/model provenance.

---

## 3. Recovering an Aborted Run & Reopening a Completed Run

### Resuming an Aborted Run

```bash
# 1. Reproduce and fix the blocking issue (e.g. a protected config or occupied port)
bash .specify/scripts/bash/check-quality-gate.sh --fix

# 2. Reset the circuit breaker with human provenance and resume
bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human
specify workflow resume
```

Always include `--source=human` when resetting manually so `.specify/telemetry.jsonl` distinguishes operator resets from workflow (`--source=workflow`) or unauthorized agent (`unspecified`) resets.

### Reopening a `completed` Run (`reopen-repair.sh`)

Spec Kit treats `completed` as terminal, so `specify workflow resume` refuses to re-enter a finished run if you later invalidate a gate (for example, after tightening `routes-manifest.json` tolerance and re-running `verify-stitch-design.sh --no-cache`). Use `reopen-repair.sh` to safely reconcile `[verify:*]` checkboxes, archive stale `verification.json` / `VERIFICATION_REPORT.md` files, and rewind `state.json` to `repair_gates`:

```bash
bash .specify/scripts/bash/reopen-repair.sh --dry-run
bash .specify/scripts/bash/reopen-repair.sh
bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human
specify workflow resume <run-id>
```

---

## 4. Unattended Run Supervision (`watch-run.sh`)

Spec Kit's workflow engine has no built-in retry for `prompt` timeouts. `watch-run.sh` wraps `specify workflow run` / `resume` and automatically resumes **only** when a step fails with `timed out`, leaving `paused` human checkpoints and genuine code/gate errors untouched:

```bash
# Launch and supervise a new unattended run
bash .specify/scripts/bash/watch-run.sh viteplus-stitch \
  -i spec="$(cat spec.input.txt)" \
  -i auto_continue=true

# Supervise an existing run ID (caps at --max-resumes=6, --delay=60s by default)
bash .specify/scripts/bash/watch-run.sh --resume=75340d30 --max-resumes=6 --delay=60
```

---

## 5. Headless Agent Permissions & Stitch MCP Setup

### Antigravity CLI (`agy`)

In headless `--print` mode, interactive permission prompts are auto-denied (`CancelCascadeInvocation`), causing agent turns to exit with zero written files:
- **Standard accounts**: Prefix unattended runs with `SPECKIT_AGY_ALLOW_ALL_TOOLS=1`.
- **Managed / Enterprise accounts**: Admin policy pins `proceed-in-sandbox`, overriding `--dangerously-skip-permissions`. Add explicit allow rules (`command(bash)`, `command(node)`, `command(npx)`, `mcp(stitch/*)`) under `permissions.allow` in `~/.gemini/antigravity-cli/settings.json`.
- **Startup timeouts with zero output**: Agent CLIs connect all configured MCP servers before starting a turn. If `guardrails` times out before printing anything, remove or fix unreachable MCP servers in your CLI config.

### Google Stitch MCP (`https://stitch.googleapis.com/mcp`)

When `has_ui=true` and `enable_stitch=true`, `design-assets` writes self-contained local wireframes to disk **first** (step `2b`, guaranteeing artifacts survive any MCP failure) and then upgrades them via Google Stitch MCP (`create_project`, `create_design_system`, `generate_screen_from_text`, `get_screen`, and **`download_file`**).

For headless CLIs such as **Pi (`pi-coding-agent`)**, connect directly to Google's official HTTP MCP endpoint in `~/.pi/agent/mcp.json` (rather than legacy 7-verb `stitch_*` wrappers that lack `download_file` and hit `HTTP 401` on raw `downloadUrl` links), and raise the per-server **`timeout` to `300` seconds** because `generate_screen_from_text` routinely takes 90–180s (exceeding the 60s MCP client default):

```json
{
  "mcpServers": {
    "stitch": {
      "type": "http",
      "url": "https://stitch.googleapis.com/mcp",
      "headers": {
        "X-Goog-Api-Key": "${STITCH_API_KEY}"
      },
      "timeout": 300
    }
  }
}
```
