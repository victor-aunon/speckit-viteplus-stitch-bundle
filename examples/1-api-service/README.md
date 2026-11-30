# Example 1: Backend API Service (`has_ui=false`)

Minimal reference workspace demonstrating how to run the `viteplus-stitch` workflow for a backend service using Clean Architecture vertical slices.

## Key Architectural Points
- **No UI Overhead (`has_ui=false`)**: Completely skips Google Stitch, Playwright visual gates, route contracts, and ghost-class checks.
- **Clean Architecture Boundaries**: Enforces strict layer isolation under `src/features/auth/{domain,application,infrastructure}`.
- **Typed Environment Guard**: `src/config/env.ts` validates `JWT_SECRET` centrally. Direct `process.env` access in feature code is strictly blocked.

## Running the Workflow in this Folder

From this directory (`examples/1-api-service/`):

```bash
# 1. Install the workflow bundle. Pin the archetype explicitly: without
#    --profile, install.sh guesses it from package.json and the source tree.
bash ../../scripts/install.sh --profile=api

# 2. Run the workflow with the high-leverage spec
specify workflow run viteplus-stitch \
  -i spec="$(cat spec.input.txt)" \
  -i scope="src/features/auth" \
  -i has_ui=false \
  -i auto_continue=true
```

> **Run it from a copy, not in place.** Inside this repository the workflow would
> `git init` a nested repository under `examples/`, which neither the outer
> repository nor its gates can see:
>
> ```bash
> cp -R examples/1-api-service /tmp/1-api-service && cd /tmp/1-api-service
> ```

> **Expected state after step 1:** `install.sh` removes the `dev` and `dev:api`
> scripts until `specs/<feature>/runtime.json` declares `kind:"http"`. This
> feature is a domain library consumed in-process, so it may never need them.
