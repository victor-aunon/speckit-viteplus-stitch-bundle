# Example 2: Client React + Vite+ SPA (`has_ui=true`)

Minimal reference workspace demonstrating how to run the `viteplus-stitch` workflow for a client-side React SPA with Google Stitch tokens and Atomic Design.

## Key Architectural Points
- **Full UI Governance (`has_ui=true`)**: Executes Stitch design token extraction, Impeccable accessibility critique, and Playwright verification.
- **Strict Design Token Consistency**: `tokens.css` defines the canonical design tokens consumed by UI components.
- **Atomic Design**: Enforces exactly one component per file.

## Running the Workflow in this Folder

From this directory (`examples/2-react-vite/`):

```bash
# 1. Install the workflow bundle. Pin the archetype explicitly: without
#    --profile, install.sh guesses it from package.json and the source tree.
bash ../../scripts/install.sh --profile=react

# 2. Run the workflow with the high-leverage spec
specify workflow run viteplus-stitch \
  -i spec="$(cat spec.input.txt)" \
  -i scope="src/features/habits" \
  -i has_ui=true \
  -i auto_continue=true
```

> **Run it from a copy, not in place.** Inside this repository the workflow would
> `git init` a nested repository under `examples/`, which neither the outer
> repository nor its gates can see:
>
> ```bash
> cp -R examples/2-react-vite /tmp/2-react-vite && cd /tmp/2-react-vite
> ```

> `index.html` is the Vite entry and ships as an empty shell: the feature wires
> its own `src/main.tsx` module into it during implementation.
