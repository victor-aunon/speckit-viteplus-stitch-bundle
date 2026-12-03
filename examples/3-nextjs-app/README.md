# Example 3: Next.js App Router Project (`has_ui=true`)

Minimal reference workspace demonstrating how to run the `viteplus-stitch` workflow for a Next.js App Router project.

## Key Architectural Points
- **App Router Structure**: Follows Next.js conventions (`src/app/<route>/page.tsx`).
- **Centralized Environment Isolation**: Server and client environment variables are validated through `src/config/env.ts`. Direct `process.env` in pages or components is blocked by `check-env-config.sh`.
- **Scoped Execution**: Allows running Spec Kit with `--scope=src/features/pricing,src/app/pricing` to target only the pricing slice and its App Router page without triggering gates on the rest of the Next.js app.

## Running the Workflow in this Folder

From this directory (`examples/3-nextjs-app/`):

```bash
# 1. Install the workflow bundle. Pin the archetype explicitly: without
#    --profile, install.sh guesses it from package.json and the source tree.
bash ../../scripts/install.sh --profile=fullstack

# 2. Run the workflow with the high-leverage spec
specify workflow run viteplus-stitch \
  -i spec="$(cat spec.input.txt)" \
  -i scope="src/features/pricing,src/app/pricing" \
  -i has_ui=true \
  -i auto_continue=true
```

> **Run it from a copy, not in place.** Inside this repository the workflow would
> `git init` a nested repository under `examples/`, which neither the outer
> repository nor its gates can see:
>
> ```bash
> cp -R examples/3-nextjs-app /tmp/3-nextjs-app && cd /tmp/3-nextjs-app
> ```
