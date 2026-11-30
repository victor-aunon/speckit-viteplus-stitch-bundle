# Reference Architecture Examples

This directory contains 4 minimal, self-contained reference examples demonstrating how the **`viteplus-stitch`** workflow executes across different architectural archetypes:

| Archetype | Focus | UI Mode | Key Validation |
|---|---|:---:|---|
| [**1. API Service**](./1-api-service/) | Backend / REST API | `has_ui=false` | Clean Architecture vertical slices, typed env config, zero UI gates. |
| [**2. React + Vite+**](./2-react-vite/) | Client SPA | `has_ui=true` | Google Stitch design tokens (`tokens.css`), routes-manifest, Atomic Design. |
| [**3. Next.js App**](./3-nextjs-app/) | Fullstack App Router | `has_ui=true` | Scoped route pages, env isolation, component contracts. |
| [**4. Vanilla Web**](./4-vanilla-web/) | Raw HTML + CSS + JS | `has_ui=true` | Zero-framework modern web, CSS custom properties, Ghost Classes compliance. |

---

## How to Test Each Example

You can inspect the minimal files in each folder or run the workflow against any of them using the one-line commands in their respective `README.md`.

**Run them from a copy, not in place.** These folders live inside the bundle's own
repository, so a workflow run here would `git init` a nested repository under
`examples/` that the outer repository can neither see nor guard:

```bash
cp -R examples/2-react-vite /tmp/2-react-vite && cd /tmp/2-react-vite
```

Every `README.md` pins its archetype with `--profile=<api|react|fullstack|vanilla>`
on purpose: leaving that to `install.sh` auto-detection is how a zero-framework
example ended up installed as a React app.

Two test suites cover this directory:

- `tests/examples-integrity.test.ts` — the starter files exist and stay clean (no
  `src/features`, no `specs/`, explicit `.gitignore` deny-list).
- `tests/examples-readme.test.ts` — every command in every `README.md` is checked
  against the real contract: installer flags that `install.sh` accepts, inputs
  that `workflow.yml` declares, the archetype's profile, `has_ui`, and the entry
  point its own `build` script needs.
