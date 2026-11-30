import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'yaml';

/**
 * The launch commands published in each example README are the entry point for
 * anyone evaluating the bundle, and `tests/examples-integrity.test.ts` never read
 * them: it only checks that the starter files exist. A missing `--profile` shipped
 * without a single failing test while silently installing the wrong archetype
 * (`examples/4-vanilla-web` got the React plugin and `@shadcn/lint`).
 *
 * These tests parse the READMEs and hold every command to the real contract:
 * installer flags that `install.sh` accepts, workflow inputs that `workflow.yml`
 * declares, and the archetype each example is documented as.
 */
describe('examples README launch commands', () => {
  const root = path.resolve(__dirname, '..');

  const examples = [
    { id: '1-api-service', profile: 'api', hasUi: false },
    { id: '2-react-vite', profile: 'react', hasUi: true },
    { id: '3-nextjs-app', profile: 'fullstack', hasUi: true },
    { id: '4-vanilla-web', profile: 'vanilla', hasUi: true },
  ] as const;

  const workflow = yaml.parse(
    fs.readFileSync(path.join(root, 'workflows/viteplus-stitch/workflow.yml'), 'utf8')
  );
  const declaredInputs = new Set(Object.keys(workflow.inputs ?? {}));

  /**
   * Flags `install.sh` really parses, read from its own `case` arms. Arms look
   * like `--profile=*)` (value flag), `--release=*|--version=*)` (alias) or
   * `--help)` (boolean), so both the `=*` and the alias have to be handled.
   */
  const installerFlags = new Set(
    [
      ...fs
        .readFileSync(path.join(root, 'scripts/install.sh'), 'utf8')
        .matchAll(/^\s*(--[a-z][a-z-]+)(?:=\*)?[)=|]/gm),
    ].map((match) => match[1])
  );

  const read = (id: string): string =>
    fs.readFileSync(path.join(root, 'examples', id, 'README.md'), 'utf8');

  /** Every fenced bash block, with line continuations folded back together. */
  const bashBlocks = (readme: string): string[] =>
    [...readme.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1].replace(/\\\n\s*/g, ' '));

  const launchCommands = (id: string): string =>
    bashBlocks(read(id))
      .filter((block) => block.includes('install.sh') || block.includes('specify workflow run'))
      .join('\n');

  it('pins the archetype install.sh must use, so no example depends on auto-detection', () => {
    for (const example of examples) {
      const commands = launchCommands(example.id);
      expect(commands, `${example.id} must invoke install.sh`).toContain('install.sh');
      expect(commands, `${example.id} must pass --profile=${example.profile}`).toContain(
        `--profile=${example.profile}`
      );
    }
  });

  it('only uses installer flags install.sh actually accepts', () => {
    const unknown: string[] = [];
    for (const example of examples) {
      for (const block of bashBlocks(read(example.id))) {
        const install = /install\.sh((?:\s+--[a-z-]+(?:=\S+)?)*)/.exec(block);
        if (!install) continue;
        for (const flag of install[1].matchAll(/--[a-z-]+/g)) {
          if (!installerFlags.has(flag[0])) unknown.push(`${example.id}: ${flag[0]}`);
        }
      }
    }
    expect(unknown).toEqual([]);
  });

  it('only passes workflow inputs the workflow declares', () => {
    const unknown: string[] = [];
    for (const example of examples) {
      for (const input of launchCommands(example.id).matchAll(/-i\s+([a-z_]+)=/g)) {
        if (!declaredInputs.has(input[1])) unknown.push(`${example.id}: -i ${input[1]}=`);
      }
    }
    expect(unknown).toEqual([]);
    // Guard the assertion itself: a rename of `has_ui` must fail here, loudly.
    expect(declaredInputs.has('has_ui')).toBe(true);
    expect(declaredInputs.has('auto_continue')).toBe(true);
  });

  it('passes has_ui matching the archetype, and reads files that exist', () => {
    for (const example of examples) {
      const commands = launchCommands(example.id);
      expect(commands, `${example.id} must pass has_ui=${example.hasUi}`).toContain(
        `-i has_ui=${example.hasUi}`
      );
      expect(commands, `${example.id} must pass the feature prompt`).toContain('-i spec=');

      for (const readFile of commands.matchAll(/\$\(cat\s+([^)\s]+)\s*\)/g)) {
        expect(
          fs.existsSync(path.join(root, 'examples', example.id, readFile[1])),
          `${example.id}: $(cat ${readFile[1]}) must exist`
        ).toBe(true);
      }
    }
  });

  it('ships the entry point its own build script needs', () => {
    // `check-bundle-budget.sh` executes the declared `build`, and `vp build`
    // resolves Vite's `index.html` entry. Two examples shipped `build: vp build`
    // with no index.html at all, i.e. a guaranteed UNRESOLVED_ENTRY on the first
    // gate run (the same failure that killed a real api-service run).
    const missing: string[] = [];
    for (const example of examples) {
      const dir = path.join(root, 'examples', example.id);
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const build = String(pkg.scripts?.build ?? '');
      if (/(^|\s)(vp|vite)\s+build/.test(build) && !fs.existsSync(path.join(dir, 'index.html'))) {
        missing.push(`${example.id}: build "${build}" has no index.html`);
      }
    }
    expect(missing).toEqual([]);
  });
});
