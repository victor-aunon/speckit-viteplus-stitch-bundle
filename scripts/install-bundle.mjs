#!/usr/bin/env node
/**
 * install-bundle.mjs — Idempotent local installer core for viteplus-stitch.
 *
 * Invoked by `scripts/install.sh` AFTER remote archives (`--zip`, `--release`, or
 * `curl ... | bash`) have been unpacked into `bundleRoot` on disk.
 *
 * IMPORTANT: Must use ONLY Node built-ins and sibling bundle `.mjs` modules
 * (`./gate-shared.mjs`, `./reconcile-package-manifest.mjs`) because unpacked
 * release archives ship without `node_modules/`.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { commandExists, detectFramework, detectProjectProfile } from './gate-shared.mjs';
import {
  reconcile,
  readTemplate,
  detectRuntimeKind,
} from './reconcile-package-manifest.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_BUNDLE_ROOT = path.resolve(path.dirname(__filename), '..');

/** Executable `.sh` entrypoints installed into `.specify/scripts/bash/`. */
export const SHIPPED_SCRIPTS = Object.freeze([
  'check-quality-gate.sh',
  'check-env-config.sh',
  'verify-stitch-design.sh',
  'check-blast-radius.sh',
  'check-contracts.sh',
  'check-ghost-classes.sh',
  'check-bundle-budget.sh',
  'emit-telemetry.sh',
  'check-tasks-complete.sh',
  'check-verification-verdict.sh',
  'bootstrap-project-env.sh',
  'build-repair-brief.sh',
  'check-design-artifacts.sh',
  'check-dev-entrypoint.sh',
  'check-bundle-preflight.sh',
  'reconcile-task-ledger.sh',
  'mark-task-done.sh',
  'pin-feature.sh',
  'repair-loop-guard.sh',
  'reopen-repair.sh',
  'design-seal.sh',
  'watch-run.sh',
]);

/** Node ESM runtime helpers installed alongside `.sh` entrypoints in `.specify/scripts/bash/`. */
export const SHIPPED_MODULES = Object.freeze([
  'gate-shared.mjs',
  'bootstrap-project-env.mjs',
  'build-repair-brief.mjs',
  'check-blast-radius.mjs',
  'check-bundle-budget.mjs',
  'check-contracts.mjs',
  'check-design-artifacts.mjs',
  'check-dev-entrypoint.mjs',
  'check-ghost-classes.mjs',
  'check-quality-gate.mjs',
  'check-tasks-complete.mjs',
  'check-verification-verdict.mjs',
  'emit-telemetry.mjs',
  'mark-task-done.mjs',
  'pin-feature.mjs',
  'reconcile-package-manifest.mjs',
  'reconcile-task-ledger.mjs',
  'render-design-goldens.mjs',
  'reopen-repair.mjs',
  'verify-stitch-design.mjs',
  'watch-run.mjs',
]);

const STATE_IGNORE_MARKER = '# >>> viteplus-stitch machine-local state (managed) >>>';
const STATE_IGNORE_BLOCK = `${STATE_IGNORE_MARKER}
# Rewritten on every run; never shareable. The repair-loop-guard also drops its
# own .gitignore inside .repair-loop/ so that directory stays out of git even if
# this block is lost.
.repair-loop/
.gate-cache/
.active-feature
.pre-specify-specs.json
.circuit-breaker-state
workflows/runs/
telemetry.jsonl
# <<< viteplus-stitch machine-local state (managed) <<<
`;

const CONSTITUTION_BODY = `### Quality Gate Integrity (NON-NEGOTIABLE)
<!-- viteplus-stitch:quality-gate-integrity -->
The agent MUST NOT modify Vite settings (\`vite.config.ts\` or any Vite/Vite+ config),
\`package.json\` quality scripts, the bundle quality gates
(\`.specify/scripts/bash/check-quality-gate.sh\`, \`check-env-config.sh\`,
\`verify-stitch-design.sh\`, \`check-contracts.sh\`, \`check-tasks-complete.sh\`,
\`check-verification-verdict.sh\`), \`.specify/extensions.yml\`, test files/snapshots, or any
lint/type/complexity rule to make a failing gate or test pass.
When a gate fails, fix the application code. If a gate is genuinely wrong, stop and
ask the human for explicit approval before changing it. Gate configuration is
human-owned; silence or a passing run is not approval.

See \`.specify/workflows/viteplus-stitch/GUARDRAILS.md\` for the full policy.

### Evidence Integrity (NON-NEGOTIABLE)
<!-- viteplus-stitch:evidence-integrity -->
A green signal is not proof. The agent MUST NOT:
- Claim completion while \`tasks.md\` has unchecked tasks (\`check-tasks-complete.sh\`).
- Report a feature as verified unless \`specs/<feature>/evidence/verification.json\`
  contains \`{"verdict":"pass"}\` (\`check-verification-verdict.sh\`).
- Treat a suite that executed zero tests, or \`verify-stitch-design.sh --tokens-only\`,
  as verification. Structural checks are not visual or behavioral proof.
- Pass \`--allow-no-tests\`, \`--allow-incomplete\`, \`--allow-missing\`,
  \`--allow-foreign-git\`, or \`--tokens-only\` without explicit human approval.
- Hand-edit evidence artifacts. Evidence is append-only (\`<gate>.history.jsonl\`).
The project root MUST own its git repository (\`git init\`); inheriting an ancestor
repository makes anti-tampering and blast radius audit the wrong tree.

### Impeccable UI Craft Lifecycle
<!-- viteplus-stitch:impeccable-lifecycle -->
When a feature contains frontend UI components (has_ui is true), the agent must follow the Impeccable lifecycle:
1. Conception (impeccable critique): critique visual hierarchy, tokens, and contrast before approving designs.
2. Robustness (impeccable harden): UI tasks must include loading skeletons, empty states, and error boundaries.
3. Polish (impeccable animate + audit): final phase must include micro-interactions (with prefers-reduced-motion) and accessibility audit.

### Real Execution & Mandatory Dependencies
<!-- viteplus-stitch:real-execution-mandate -->
The agent MUST install dependencies (\`vp install\` or \`npm install\`) via terminal whenever \`package.json\` is created or modified. Checking tasks without a functioning \`node_modules/\` directory is prohibited.
NEVER use \`read_file\`, \`list_directory\`, or file tools on \`node_modules/\` (symlinks trigger fatal sandbox errors). Diagnose packages exclusively via terminal: \`npm ls\`, \`npm install\`, or \`vp check\`.
The agent MUST execute \`.specify/scripts/bash/check-quality-gate.sh\` via terminal after completing each task in \`tasks.md\`. Spec Kit executes automated quality gates as non-agent shell steps with an automated self-healing repair window.

### Subagent-Driven Execution Architecture
<!-- viteplus-stitch:subagent-execution -->
To prevent cognitive drift, memory saturation, and timeouts on large feature sets:
1. Dispatch each task in \`tasks.md\` to an isolated, ephemeral worker subagent (e.g. \`@generalist\`).
2. Provide only the task scope and target file paths; do not forward bloated session history.
3. Require the worker subagent to run \`check-quality-gate.sh\` and return only a 3-line status before disposing of its context.
`;

const EXTENSIONS_HOOKS_BLOCK = `  after_task:
    - name: "project-bootstrap"
      description: "Idempotent git init + baseline commit and Playwright/design-audit template materialization"
      command: ".specify/scripts/bash/bootstrap-project-env.sh"
      optional: false
    - name: "viteplus-quality-gate"
      description: "Runs vp check (Airbnb linter, Oxlint, types, complexity, architecture layer boundaries, typed env config guard, and scoped regression tests without build)"
      command: ".specify/scripts/bash/check-quality-gate.sh --skip-build \${SPECIFY_SCOPE:+--scope=$SPECIFY_SCOPE}"
      optional: false
    - name: "stitch-tokens-gate"
      description: "Validates Stitch CSS design tokens without running full visual Playwright suite"
      command: ".specify/scripts/bash/verify-stitch-design.sh --tokens-only --skip-orphans \${SPECIFY_SCOPE:+--scope=$SPECIFY_SCOPE}"
      optional: false
  after_implement:
    - name: "project-bootstrap"
      description: "Idempotent git init + baseline commit and Playwright/design-audit template materialization"
      command: ".specify/scripts/bash/bootstrap-project-env.sh"
      optional: false
    - name: "final-quality-gate"
      description: "Comprehensive final verification of quality, architecture, production build, and full test suite (scoped inside a feature slice when one is set)"
      command: ".specify/scripts/bash/check-quality-gate.sh \${SPECIFY_SCOPE:+--scope=$SPECIFY_SCOPE}"
      optional: false
    - name: "bundle-budget-gate"
      description: "Validates production build performance and bundle size limits"
      command: ".specify/scripts/bash/check-bundle-budget.sh"
      optional: false
    - name: "tasks-completion-gate"
      description: "Fails when tasks.md still contains unchecked tasks, so a scaffold cannot be reported as complete"
      command: ".specify/scripts/bash/check-tasks-complete.sh"
      optional: false
    - name: "final-visual-gate"
      description: "Comprehensive final visual audit against Stitch designs"
      command: ".specify/scripts/bash/verify-stitch-design.sh"
      optional: false
`;

const BOOTSTRAP_HOOK = `    - name: "project-bootstrap"
      description: "Idempotent git init + baseline commit and Playwright/design-audit template materialization"
      command: ".specify/scripts/bash/bootstrap-project-env.sh"
      optional: false`;

const TASKS_HOOK = `    - name: "tasks-completion-gate"
      description: "Fails when tasks.md still contains unchecked tasks, so a scaffold cannot be reported as complete"
      command: ".specify/scripts/bash/check-tasks-complete.sh"
      optional: false`;

/** Resolves `bundle.version` from `bundle.yml` (two-space indented under `bundle:`). */
export function resolveBundleVersion(bundleRoot) {
  const manifestPath = path.join(bundleRoot, 'bundle.yml');
  if (!fs.existsSync(manifestPath)) return '';
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const match = /^  version:\s*"([^"]+)"/m.exec(raw);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function insertHookAfterSection(extensionsFile, section, hookName, hookBody, log) {
  const raw = fs.readFileSync(extensionsFile, 'utf8');
  const lines = raw.split('\n');
  const out = [];
  let inserted = false;

  for (const line of lines) {
    out.push(line);
    if (!inserted && line === `  ${section}:`) {
      out.push(hookBody);
      inserted = true;
    }
  }

  const next = out.join('\n');
  if (inserted && next.includes(`name: "${hookName}"`)) {
    fs.writeFileSync(extensionsFile, next, 'utf8');
    log(`✓ Added ${hookName} hook to ${extensionsFile}`);
  }
}

export function parseInstallArgs(argv) {
  const opts = {
    bundleRoot: DEFAULT_BUNDLE_ROOT,
    targetDir: '.',
    profile: '',
    allowToolchainDowngrade: false,
  };

  for (const arg of argv) {
    if (arg.startsWith('--bundle-root=')) opts.bundleRoot = arg.slice('--bundle-root='.length);
    else if (arg.startsWith('--target-dir=')) opts.targetDir = arg.slice('--target-dir='.length);
    else if (arg.startsWith('--profile=')) opts.profile = arg.slice('--profile='.length);
    else if (arg === '--allow-toolchain-downgrade') opts.allowToolchainDowngrade = true;
  }

  opts.bundleRoot = path.resolve(opts.bundleRoot);
  opts.targetDir = path.resolve(opts.targetDir);
  return opts;
}

export function installBundle({
  bundleRoot = DEFAULT_BUNDLE_ROOT,
  targetDir = process.cwd(),
  profile = '',
  allowToolchainDowngrade = false,
  env = process.env,
  log = (line) => console.log(line),
} = {}) {
  const resolvedBundleRoot = path.resolve(bundleRoot);
  const resolvedTargetDir = path.resolve(targetDir);
  const specifyDir = path.join(resolvedTargetDir, '.specify');

  const bundleVersion = resolveBundleVersion(resolvedBundleRoot);
  if (bundleVersion) {
    log(`Installing viteplus-stitch bundle v${bundleVersion} into: ${resolvedTargetDir}...`);
  } else {
    log(`Installing viteplus-stitch bundle into: ${resolvedTargetDir}...`);
    log(`⚠️  Could not resolve bundle.version from ${resolvedBundleRoot}/bundle.yml`);
  }

  const workflowDestDir = path.join(specifyDir, 'workflows/viteplus-stitch');
  const scriptsDestDir = path.join(specifyDir, 'scripts/bash');
  const templatesDestDir = path.join(specifyDir, 'templates');

  fs.mkdirSync(workflowDestDir, { recursive: true });
  fs.mkdirSync(scriptsDestDir, { recursive: true });
  fs.mkdirSync(templatesDestDir, { recursive: true });

  // 1. Copy workflow definition
  fs.copyFileSync(
    path.join(resolvedBundleRoot, 'workflows/viteplus-stitch/workflow.yml'),
    path.join(workflowDestDir, 'workflow.yml')
  );

  // 2. Copy executable `.sh` scripts and `.mjs` helper modules
  for (const script of SHIPPED_SCRIPTS) {
    const src = path.join(resolvedBundleRoot, 'scripts', script);
    const dest = path.join(scriptsDestDir, script);
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o755);
  }

  for (const mod of SHIPPED_MODULES) {
    const src = path.join(resolvedBundleRoot, 'scripts', mod);
    const dest = path.join(scriptsDestDir, mod);
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o644);
  }

  // 3. Copy templates
  const bundleTemplatesDir = path.join(resolvedBundleRoot, 'templates');
  if (fs.existsSync(bundleTemplatesDir)) {
    for (const entry of fs.readdirSync(bundleTemplatesDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        fs.copyFileSync(
          path.join(bundleTemplatesDir, entry.name),
          path.join(templatesDestDir, entry.name)
        );
      }
    }
  }

  for (const tmpl of ['playwright.design.config.ts', 'design-audit.spec.ts']) {
    const suffixed = path.join(templatesDestDir, `${tmpl}.tmpl`);
    const unsuffixed = path.join(templatesDestDir, tmpl);
    if (fs.existsSync(suffixed) && !fs.existsSync(unsuffixed)) {
      fs.copyFileSync(suffixed, unsuffixed);
    }
  }

  const viteEnvFile = path.join(resolvedTargetDir, 'vite-env.d.ts');
  const viteEnvTmpl = path.join(templatesDestDir, 'vite-env.d.ts.tmpl');
  if (!fs.existsSync(viteEnvFile) && fs.existsSync(viteEnvTmpl)) {
    fs.copyFileSync(viteEnvTmpl, viteEnvFile);
    log('✓ Initialized vite-env.d.ts (vite/client types: import.meta.env, CSS modules)');
  }

  // 3b. Keep machine-local state out of git
  const specifyGitignore = path.join(specifyDir, '.gitignore');
  const existingIgnore = fs.existsSync(specifyGitignore)
    ? fs.readFileSync(specifyGitignore, 'utf8')
    : '';
  if (!existingIgnore.includes(STATE_IGNORE_MARKER)) {
    const prefix = existingIgnore && !existingIgnore.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(specifyGitignore, `${prefix}${STATE_IGNORE_BLOCK}`, 'utf8');
  }

  // 4. Install guardrails, auditor protocol, and constitution sections
  const guardrailsSrc = path.join(bundleTemplatesDir, 'guardrails.md');
  if (fs.existsSync(guardrailsSrc)) {
    fs.copyFileSync(guardrailsSrc, path.join(workflowDestDir, 'GUARDRAILS.md'));
  }
  const auditorSrc = path.join(bundleTemplatesDir, 'auditor.md');
  if (fs.existsSync(auditorSrc)) {
    fs.copyFileSync(auditorSrc, path.join(workflowDestDir, 'AUDITOR.md'));
  }

  const memoryDir = path.join(specifyDir, 'memory');
  const constitutionFile = path.join(memoryDir, 'constitution.md');
  fs.mkdirSync(memoryDir, { recursive: true });

  if (!fs.existsSync(constitutionFile)) {
    fs.writeFileSync(
      constitutionFile,
      `# Project Constitution\n\n## Core Principles\n\n${CONSTITUTION_BODY}`,
      'utf8'
    );
  } else {
    const currentConstitution = fs.readFileSync(constitutionFile, 'utf8');
    if (!currentConstitution.includes('viteplus-stitch:quality-gate-integrity')) {
      const upgraded = CONSTITUTION_BODY.replace(
        /^### Quality Gate Integrity/,
        '## Quality Gate Integrity'
      );
      fs.appendFileSync(constitutionFile, `\n${upgraded}`, 'utf8');
    }
  }

  // 5. Configure and upgrade hooks in .specify/extensions.yml idempotently
  const extensionsFile = path.join(specifyDir, 'extensions.yml');
  if (!fs.existsSync(extensionsFile)) {
    fs.copyFileSync(
      path.join(resolvedBundleRoot, 'extensions/extensions.yml'),
      extensionsFile
    );
  } else {
    const extRaw = fs.readFileSync(extensionsFile, 'utf8');
    if (!extRaw.includes('check-quality-gate.sh')) {
      if (/^hooks:/m.test(extRaw)) {
        const prefix = extRaw.endsWith('\n') ? '' : '\n';
        fs.appendFileSync(extensionsFile, `${prefix}${EXTENSIONS_HOOKS_BLOCK}`, 'utf8');
      } else {
        fs.appendFileSync(extensionsFile, `\nhooks:\n${EXTENSIONS_HOOKS_BLOCK}`, 'utf8');
      }
    }
  }

  if (fs.existsSync(extensionsFile)) {
    const currentExt = fs.readFileSync(extensionsFile, 'utf8');
    if (!currentExt.includes('project-bootstrap')) {
      insertHookAfterSection(
        extensionsFile,
        'after_task',
        'project-bootstrap',
        BOOTSTRAP_HOOK,
        log
      );
      insertHookAfterSection(
        extensionsFile,
        'after_implement',
        'project-bootstrap',
        BOOTSTRAP_HOOK,
        log
      );
    }
    const refreshedExt = fs.readFileSync(extensionsFile, 'utf8');
    if (!refreshedExt.includes('tasks-completion-gate')) {
      insertHookAfterSection(
        extensionsFile,
        'after_implement',
        'tasks-completion-gate',
        TASKS_HOOK,
        log
      );
    }
  }

  // 6. Provision or augment root AGENTS.md for the detected/declared profile
  const agentsFile = path.join(resolvedTargetDir, 'AGENTS.md');
  const targetProfile = profile || detectProjectProfile(resolvedTargetDir);
  let resolvedAgentsTmpl = path.join(bundleTemplatesDir, `AGENTS.${targetProfile}.md.tmpl`);
  if (!fs.existsSync(resolvedAgentsTmpl)) {
    resolvedAgentsTmpl = path.join(bundleTemplatesDir, 'AGENTS.md.tmpl');
  }

  if (!fs.existsSync(agentsFile)) {
    if (fs.existsSync(resolvedAgentsTmpl)) {
      fs.copyFileSync(resolvedAgentsTmpl, agentsFile);
      log(`✓ Initialized AGENTS.md with ${targetProfile} profile`);
    }
  } else {
    const existingAgents = fs.readFileSync(agentsFile, 'utf8');
    if (
      !existingAgents.includes('viteplus-stitch:agents-instructions') &&
      fs.existsSync(resolvedAgentsTmpl)
    ) {
      fs.appendFileSync(
        agentsFile,
        `\n${fs.readFileSync(resolvedAgentsTmpl, 'utf8')}`,
        'utf8'
      );
      log(`✓ Appended ${targetProfile} profile instructions to existing AGENTS.md`);
    }
  }

  // 6b. Resolve runtime framework once
  const framework = detectFramework(resolvedTargetDir);
  if (framework !== 'vite') {
    log(
      `✓ Detected runtime framework: ${framework} (its own dev/build commands win over vp built-ins)`
    );
  }

  // 7. Provision or reconcile package.json in-process
  const packageFile = path.join(resolvedTargetDir, 'package.json');
  const packageTmpl = path.join(bundleTemplatesDir, 'package.json.tmpl');
  let pkgSeeded = false;
  if (!fs.existsSync(packageFile) && fs.existsSync(packageTmpl)) {
    fs.copyFileSync(packageTmpl, packageFile);
    pkgSeeded = true;
    log(`✓ Initialized starter package.json from the ${targetProfile} seed`);
  }

  if (fs.existsSync(packageFile)) {
    let parsedManifest = null;
    try {
      parsedManifest = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    } catch {
      log(
        `⚠️  [INSTALL WARNING]: ${packageFile} is not valid JSON; scripts and dependencies were left untouched.`
      );
    }

    if (parsedManifest) {
      const recResult = reconcile(parsedManifest, {
        profile: targetProfile,
        framework,
        template: readTemplate(packageTmpl),
        designScript: targetProfile !== 'api',
        playwrightDeps: false,
        seed: pkgSeeded,
        allowToolchainDowngrade,
        projectRoot: resolvedTargetDir,
        runtimeKind: detectRuntimeKind(resolvedTargetDir, ''),
      });
      if (recResult.changed) {
        fs.writeFileSync(
          packageFile,
          `${JSON.stringify(recResult.manifest, null, 2)}\n`,
          'utf8'
        );
        log('✓ Ensured baseline scripts and toolchain dependencies in existing package.json');
        for (const note of recResult.notes) {
          if (note) log(`  ${note}`);
        }
      }
    }
  }

  // 7b. Provision vite.config.ts when absent, or warn about non-repairable defects
  const viteConfigFile = path.join(resolvedTargetDir, 'vite.config.ts');
  const vanillaTmpl = path.join(bundleTemplatesDir, 'vite.config.vanilla.ts.tmpl');
  const agnosticTmpl = path.join(bundleTemplatesDir, 'vite.config.agnostic.ts.tmpl');
  const reactTmpl = path.join(bundleTemplatesDir, 'vite.config.ts.tmpl');

  if (!fs.existsSync(viteConfigFile)) {
    if (targetProfile === 'vanilla' && fs.existsSync(vanillaTmpl)) {
      fs.copyFileSync(vanillaTmpl, viteConfigFile);
      log(
        '✓ Initialized vite.config.ts (vanilla web profile: no React plugin, no shadcn component contract)'
      );
    } else if (
      (framework !== 'vite' || targetProfile === 'api' || targetProfile === 'fullstack') &&
      fs.existsSync(agnosticTmpl)
    ) {
      fs.copyFileSync(agnosticTmpl, viteConfigFile);
      log(
        `✓ Detected ${framework} (${targetProfile} profile): initialized vite.config.ts (Vite+ lint/fmt/boundaries only, no Vite bundler plugins)`
      );
      log(
        '  `vite-plus` is added to devDependencies above, so `npm install` brings the `vp` CLI in.'
      );
    } else if (fs.existsSync(reactTmpl)) {
      fs.copyFileSync(reactTmpl, viteConfigFile);
      log('✓ Initialized vite.config.ts (React plugin + Vite+ lint rules)');
    }
  } else {
    const existingViteConfig = fs.readFileSync(viteConfigFile, 'utf8');
    if (!existingViteConfig.includes('ignorePatterns')) {
      log('');
      log(`⚠️  [INSTALL WARNING]: ${viteConfigFile} declares no \`ignorePatterns\`.`);
      log('   `vp check` therefore formats and lints two trees the workflow forbids');
      log('   the agent to touch, which makes the repair loop unwinnable:');
      log('     .specify/**           protected by check-blast-radius.sh; a --fix pass');
      log('                           there is a violation the agent cannot repair');
      log('     specs/**/evidence/**  written by the gates; the agent may not edit it,');
      log('                           and an unformatted evidence file fails code_quality');
      log('   Add to BOTH the `lint` and `fmt` blocks:');
      log(
        "     const IGNORED_GENERATED_PATHS = ['.specify/**', 'specs/**/evidence/**', 'specs/**/designs/**'];"
      );
      log('     lint: { ignorePatterns: IGNORED_GENERATED_PATHS, ... }');
      log('     fmt:  { ignorePatterns: IGNORED_GENERATED_PATHS, ... }');
    }
    if (
      existingViteConfig.includes("from 'vite'") &&
      /^\s*(lint|fmt):/m.test(existingViteConfig)
    ) {
      log('');
      log(`⚠️  [INSTALL WARNING]: ${viteConfigFile} imports \`defineConfig\` from 'vite'`);
      log("   but declares Vite+ `lint`/`fmt` blocks. Vite's UserConfigExport does not");
      log(
        '   know them, so with `lint.options.typeCheck` the config fails its own gate'
      );
      log("   with TS2769. Import `defineConfig` from 'vite-plus' instead.");
    }
  }

  // 9. Register in workflow-registry.json if present
  const registryFile = path.join(specifyDir, 'workflows/workflow-registry.json');
  if (fs.existsSync(registryFile)) {
    try {
      const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
      const reg = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
      reg.workflows = reg.workflows || {};
      reg.workflows['viteplus-stitch'] = {
        name: 'Vite+ Stitch SDD Lifecycle',
        version: bundleVersion,
        description:
          'Deterministic SDD workflow featuring Vite+, Google Stitch MCP, phase checkpoints, and architectural, env-config & visual quality gates',
        source: 'local-bundle',
        installed_at: timestamp,
        updated_at: timestamp,
      };
      fs.writeFileSync(registryFile, JSON.stringify(reg, null, 2), 'utf8');
    } catch {
      // leave malformed registry untouched
    }
  }

  // 10. Git ownership pre-flight warning
  if (commandExists('git', env)) {
    const gitProbe = spawnSync('git', ['-C', resolvedTargetDir, 'rev-parse', '--show-toplevel'], {
      env,
      stdio: 'ignore',
    });
    if (gitProbe.status !== 0) {
      log(`⚠️  No git repository detected in ${resolvedTargetDir}.`);
      log(
        '   Run \'git init && git add -A && git commit -m "chore: baseline"\' before the workflow.'
      );
      log('   Anti-tampering and blast radius gates fail (or go blind) without it.');
    }
  }

  log(`✅ Installation of viteplus-stitch completed successfully in ${resolvedTargetDir}`);
  return 0;
}

const isDirectEntry =
  process.argv[1] &&
  (() => {
    try {
      return realpathSync(process.argv[1]) === realpathSync(__filename);
    } catch {
      return false;
    }
  })();

if (isDirectEntry) {
  process.exit(installBundle(parseInstallArgs(process.argv.slice(2))));
}
