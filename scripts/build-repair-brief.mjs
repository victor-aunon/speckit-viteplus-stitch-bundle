#!/usr/bin/env node
// ==============================================================================
// build-repair-brief.mjs — Evidence-Driven Dynamic Repair Brief Builder
// ------------------------------------------------------------------------------
// Reads specs/<feature>/evidence/*.json and emits ONLY:
//   1. Pre-resolved active feature directory, profile, scope, and green gates.
//   2. Structured failure evidence & log tails for gates that actually failed.
//   3. Repair playbook clauses strictly matching the failing gates and profile.
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  inspectActiveFeatureResolution,
  formatAmbiguousFeatureError,
} from './gate-shared.mjs';

const __filename = fileURLToPath(import.meta.url);

function parseBoolFlag(value) {
  const norm = String(value ?? '').trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'no') return false;
  return null;
}

export const HELP_TEXT = `Usage: build-repair-brief.sh [options]

Builds a targeted, evidence-driven repair brief from specs/<feature>/evidence/*.json
so the repair agent receives only the failure context and rules that apply.

Options:
  --help                 Show this help message
  --feature-dir=<path>   Feature directory (default: newest under specs/)
  --evidence-dir=<path>  Evidence directory (default: <feature-dir>/evidence)
  --has-ui=<bool>        Whether this feature has UI (true/false, default: true)
  --scope=<path>         Active feature slice scope (optional)

Exit Codes:
  0                      Brief generated on stdout
  2                      Invalid CLI option
`;

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readLatestHistoryEntry(jsonPath) {
  const historyPath = jsonPath.replace(/\.json$/, '.history.jsonl');
  try {
    if (!fs.existsSync(historyPath) || !fs.statSync(historyPath).isFile()) return null;
    const lines = fs
      .readFileSync(historyPath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return null;
    return JSON.parse(lines.at(-1));
  } catch {
    return null;
  }
}

function tailLines(text, maxLines = 30) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && idx < arr.length - 1));
  if (lines.length <= maxLines) return lines;
  return [`... (${lines.length - maxLines} earlier line(s) omitted) ...`, ...lines.slice(-maxLines)];
}

function findErrorContextFiles(cwd, limit = 6) {
  const root = path.join(cwd, 'test-results');
  const found = [];
  if (!fs.existsSync(root)) return found;

  const walk = (dir, depth) => {
    if (depth > 4 || found.length >= limit) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= limit) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name === 'error-context.md') {
        found.push(path.relative(cwd, full).replace(/\\/g, '/'));
      }
    }
  };

  walk(root, 0);
  return found;
}

function extractPendingTasks(absTasksPath, maxItems = 10) {
  const untagged = [];
  const tagged = [];
  let untaggedTotal = 0;
  let taggedTotal = 0;

  try {
    if (!fs.existsSync(absTasksPath) || !fs.statSync(absTasksPath).isFile()) {
      return { exists: false, untagged, tagged, untaggedTotal, taggedTotal };
    }
    const lines = fs.readFileSync(absTasksPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!/^\s*[-*]\s+\[ \]\s/.test(line)) continue;
      const formatted = `line ${i + 1}: ${line.trim()}`;
      if (/\[verify:[A-Za-z0-9_-]+\]/.test(line)) {
        taggedTotal += 1;
        if (tagged.length < maxItems) tagged.push(formatted);
      } else {
        untaggedTotal += 1;
        if (untagged.length < maxItems) untagged.push(formatted);
      }
    }
    return { exists: true, untagged, tagged, untaggedTotal, taggedTotal };
  } catch {
    return { exists: false, untagged, tagged, untaggedTotal, taggedTotal };
  }
}

export function buildRepairBrief({
  cwd = process.cwd(),
  env = process.env,
  featureDir = '',
  evidenceDir = '',
  hasUi = true,
  scope = '',
} = {}) {
  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));
  const featureRes = inspectActiveFeatureResolution(cwd, featureDir, env);
  const resolvedFeature = featureRes.featureDir;
  const resolvedEvidenceRel =
    evidenceDir || (resolvedFeature ? `${resolvedFeature}/evidence` : '');
  const absEvidenceDir = resolvedEvidenceRel ? resolveCwd(resolvedEvidenceRel) : '';
  const scopeFlag = scope ? ` --scope=${scope}` : '';

  const gateDefs = [
    { id: 'quality', file: 'quality-gate.json', label: 'Quality Gate', applicable: true },
    { id: 'bundle', file: 'bundle-budget.json', label: 'Bundle Budget Gate', applicable: true },
    {
      id: 'runtime',
      file: 'runtime-entrypoint.json',
      label: 'Runtime Entrypoint Gate',
      applicable: !hasUi,
    },
    {
      id: 'design_artifacts',
      file: 'design-artifacts.json',
      label: 'Design Artifacts Gate',
      applicable: hasUi,
    },
    {
      id: 'contracts',
      file: 'contracts.json',
      label: 'Contracts & Ghost-Classes Gate',
      applicable: hasUi,
    },
    {
      id: 'visual',
      file: 'stitch-design.json',
      label: 'Playwright Visual & Token Gate',
      applicable: hasUi,
    },
    { id: 'tasks', file: 'tasks.json', label: 'Task Completion Gate', applicable: true },
  ];

  const states = new Map();
  const greenLabels = [];
  const staleWarnings = [];

  for (const def of gateDefs) {
    if (!def.applicable) continue;
    const absPath = absEvidenceDir ? path.join(absEvidenceDir, def.file) : '';
    const json = absPath ? readJsonSafe(absPath) : null;
    const latestHistory = absPath ? readLatestHistoryEntry(absPath) : null;

    if (
      json &&
      latestHistory &&
      json.status === 'failed' &&
      latestHistory.status === 'passed' &&
      latestHistory.timestamp &&
      (!json.timestamp || latestHistory.timestamp > json.timestamp)
    ) {
      staleWarnings.push(
        `${def.file} reports 'failed', but ${def.file.replace(/\.json$/, '.history.jsonl')} has a newer 'passed' entry (${latestHistory.timestamp}). Re-run the gate before editing green code.`
      );
    }

    const status = json && typeof json.status === 'string' ? json.status : 'missing';
    states.set(def.id, { ...def, status, json, relPath: resolvedEvidenceRel ? `${resolvedEvidenceRel}/${def.file}` : def.file });
    if (status === 'passed' || status === 'skipped') {
      greenLabels.push(`${def.label} (${status})`);
    }
  }

  // Check whether UI designs exist on disk when hasUi is true
  const designsRel = resolvedFeature ? `${resolvedFeature}/designs` : 'specs/<active-feature>/designs';
  const absDesigns = resolvedFeature ? resolveCwd(designsRel) : '';
  const hasDesignsDir = Boolean(
    absDesigns && fs.existsSync(absDesigns) && fs.statSync(absDesigns).isDirectory()
  );
  const hasManifestOnDisk =
    hasDesignsDir && fs.existsSync(path.join(absDesigns, 'routes-manifest.json'));
  const hasTokensOnDisk = hasDesignsDir && fs.existsSync(path.join(absDesigns, 'tokens.css'));
  const hasHtmlScreensOnDisk =
    hasDesignsDir &&
    fs.readdirSync(absDesigns).some((name) => name.endsWith('.html'));
  const missingCoreDesignFiles =
    hasUi && (!hasDesignsDir || !hasManifestOnDisk || !hasTokensOnDisk || !hasHtmlScreensOnDisk);

  const failingIds = [...states.values()]
    .filter((entry) => entry.status === 'failed' || entry.status === 'reject')
    .map((entry) => entry.id);

  // Fallback mode when a gate exited non-zero (e.g. exit code 2 config/port error)
  // before writing a `failed` snapshot to evidence/*.json.
  const fallbackMode = failingIds.length === 0;

  const out = [];
  out.push('ACTIVE REPAIR BRIEF (GENERATED DETERMINISTICALLY FROM EVIDENCE):');
  out.push(`- Active feature directory: \`${resolvedFeature || '(not found under specs/)'}\``);
  if (featureRes.ambiguous) {
    out.push(`- ${formatAmbiguousFeatureError(featureRes.candidates).replace(/\n/g, '\n  ')}`);
  }
  out.push(
    `- Feature profile: ${hasUi ? 'UI feature (`has_ui=true`)' : 'Headless / non-UI feature (`has_ui=false`)'}`
  );
  if (scope) {
    out.push(
      `- Active slice scope: \`${scope}\` — restrict source edits to this slice and pass \`--scope=${scope}\` to scoped gates.`
    );
  }
  if (greenLabels.length > 0) {
    out.push(`- Already passing/skipped (do NOT break): ${greenLabels.join(', ')}`);
  }
  for (const warn of staleWarnings) {
    out.push(`- STALE EVIDENCE NOTICE: ${warn}`);
  }

  out.push('');
  if (fallbackMode) {
    out.push('FAILING GATES SNAPSHOT:');
    out.push(
      '- No `status: "failed"` artifact was recorded in `evidence/*.json` (a gate likely exited 2 on an environment, port, or missing-file precondition).'
    );
    const cmds = [
      `bash .specify/scripts/bash/check-quality-gate.sh${scopeFlag}`,
      'bash .specify/scripts/bash/check-bundle-budget.sh',
      ...(hasUi
        ? [
            `bash .specify/scripts/bash/check-contracts.sh --require-ui${scopeFlag}`,
            `bash .specify/scripts/bash/verify-stitch-design.sh --require-ui${scopeFlag}`,
          ]
        : ['bash .specify/scripts/bash/check-dev-entrypoint.sh --require-contract']),
      'bash .specify/scripts/bash/check-tasks-complete.sh',
    ];
    out.push('- Run these gates directly in your terminal (if available) to surface the exact exit-2 error:');
    for (const c of cmds) out.push(`  * \`${c}\``);
  } else {
    out.push(`FAILING GATES (${failingIds.length}):`);

    for (const id of failingIds) {
      const entry = states.get(id);
      const data = entry.json || {};

      if (id === 'quality') {
        const failedStep = data.failed_step || data.failure?.step || 'unknown';
        const testsExec =
          typeof data.tests_executed === 'number' ? `, tests_executed=${data.tests_executed}` : '';
        out.push(`1. [QUALITY GATE FAILED] (\`${entry.relPath}\` — step: \`${failedStep}\`${testsExec})`);
        if (data.checks && typeof data.checks === 'object') {
          const redChecks = Object.entries(data.checks)
            .filter(([, v]) => v === 'failed')
            .map(([k]) => k);
          if (redChecks.length > 0) {
            out.push(`   Failed sub-checks: ${redChecks.join(', ')}`);
          }
        }
        if (data.failure?.output) {
          out.push('   Captured failure tail:');
          for (const line of tailLines(data.failure.output, 25)) {
            out.push(`     ${line}`);
          }
        }
        out.push(`   Re-verify with: \`bash .specify/scripts/bash/check-quality-gate.sh${scopeFlag}\``);
      } else if (id === 'bundle') {
        const m = data.metrics || {};
        out.push(
          `1. [BUNDLE BUDGET FAILED] (\`${entry.relPath}\` — largest_chunk=${m.largest_chunk_kb ?? '?'}KB/${m.max_chunk_kb ?? '?'}KB${m.largest_chunk_name ? ` [${m.largest_chunk_name}]` : ''}, total=${m.total_bundle_kb ?? '?'}KB/${m.max_total_kb ?? '?'}KB, empty=${Boolean(m.empty)})`
        );
        out.push('   Re-verify with: `bash .specify/scripts/bash/check-bundle-budget.sh`');
      } else if (id === 'runtime') {
        const m = data.metrics || {};
        out.push(
          `1. [RUNTIME ENTRYPOINT FAILED] (\`${entry.relPath}\` — kind=${m.kind || 'none'}, command=${m.command || 'unset'}, port=${m.port || 0}${m.url ? `, url=${m.url}` : ''})`
        );
        if (m.reason) out.push(`   Reason: ${m.reason}`);
        out.push(
          '   Re-verify with: `bash .specify/scripts/bash/check-dev-entrypoint.sh --require-contract`'
        );
      } else if (id === 'design_artifacts') {
        const missingList = Array.isArray(data.missing) ? data.missing.join(', ') : 'unknown';
        out.push(`1. [DESIGN ARTIFACTS FAILED] (\`${entry.relPath}\` — missing: ${missingList})`);
        out.push('   Re-verify with: `bash .specify/scripts/bash/check-design-artifacts.sh`');
      } else if (id === 'contracts') {
        out.push(
          `1. [CONTRACTS GATE FAILED] (\`${entry.relPath}\` — manifest: \`${data.manifest_file || `${designsRel}/routes-manifest.json`}\`, screens=${data.screens_count ?? 0})`
        );
        out.push(
          `   Re-verify with: \`bash .specify/scripts/bash/check-contracts.sh --require-ui${scopeFlag}\``
        );
      } else if (id === 'visual') {
        out.push(
          `1. [VISUAL GATE FAILED] (\`${entry.relPath}\` — tokens_count=${data.tokens_count ?? 0}${data.tokens_only ? ', tokens_only=true (invalid for UI proof)' : ''})`
        );
        if (Array.isArray(data.warnings) && data.warnings.length > 0) {
          for (const w of data.warnings.slice(0, 5)) out.push(`   Warning: ${w}`);
        }
        const errContexts = findErrorContextFiles(cwd);
        if (errContexts.length > 0) {
          out.push(`   Playwright error context(s): ${errContexts.map((p) => `\`${p}\``).join(', ')}`);
        }
        out.push(
          `   Re-verify with: \`bash .specify/scripts/bash/verify-stitch-design.sh --require-ui${scopeFlag}\``
        );
      } else if (id === 'tasks') {
        const tasksRel = data.tasks_file || (resolvedFeature ? `${resolvedFeature}/tasks.md` : 'tasks.md');
        const absTasks = resolveCwd(tasksRel);
        const pendingInfo = extractPendingTasks(absTasks);
        out.push(
          `1. [TASKS GATE FAILED] (\`${entry.relPath}\` — pending=${data.tasks_pending ?? '?'} of ${data.tasks_total ?? '?'}, reason=${data.reason || 'unchecked_tasks'})`
        );
        if (pendingInfo.exists) {
          out.push(
            `   Owner split in \`${tasksRel}\`: ${pendingInfo.untaggedTotal} implementation task(s), ${pendingInfo.taggedTotal} \`[verify:*]\` gate-derived task(s).`
          );
          for (const item of pendingInfo.untagged) out.push(`     - [impl] ${item}`);
          for (const item of pendingInfo.tagged) out.push(`     - [derived] ${item}`);
        }
        out.push('   Re-verify with: `bash .specify/scripts/bash/check-tasks-complete.sh`');
      }
    }
  }

  // Targeted Repair Playbook Clauses
  const activeSet = new Set(failingIds);
  const includeQuality = fallbackMode || activeSet.has('quality');
  const includeBundle = fallbackMode || activeSet.has('bundle');
  const includeRuntime = !hasUi && (fallbackMode || activeSet.has('runtime'));
  const includeMissingDesigns =
    hasUi &&
    (missingCoreDesignFiles ||
      activeSet.has('design_artifacts') ||
      (fallbackMode && !hasDesignsDir));
  const includeContracts = hasUi && (fallbackMode || activeSet.has('contracts'));
  const includeVisual = hasUi && (fallbackMode || activeSet.has('visual'));
  const includeTasks = fallbackMode || activeSet.has('tasks');

  out.push('');
  out.push('TARGETED REPAIR PLAYBOOK (APPLICABLE TO THIS FAILURE SET ONLY):');

  if (includeQuality) {
    const qData = states.get('quality')?.json || {};
    const qStep = qData.failed_step || qData.failure?.step || '';
    out.push(
      '- WHITESPACE IS NOT THE WORK: `check-quality-gate.sh` auto-fixes formatting-only issues itself. Focus strictly on lint, type, architectural complexity, test, env-config, and build errors.'
    );
    if (
      fallbackMode ||
      qStep === 'regression_tests' ||
      qData.tests_executed === 0 ||
      qData.checks?.regression_tests === 'failed'
    ) {
      out.push(
        '- ZERO EXECUTED / FAILING TESTS: write real co-located unit/integration tests covering the feature slice and fix failing assertions, then re-run `check-quality-gate.sh`. A scaffold placeholder is not an implementation.'
      );
    }
    if (
      fallbackMode ||
      qStep === 'dependencies' ||
      qStep === 'build' ||
      qStep === 'code_quality'
    ) {
      out.push(
        '- DEPENDENCIES: install missing packages via `npm install` / `vp install` in the terminal. NEVER use file-reading tools on `node_modules/`.'
      );
    }
  }

  if (includeBundle) {
    out.push(
      '- BUNDLE BUDGET: reduce chunk/total bundle size in application code (lazy-load heavy routes/components via dynamic `import()`, replace oversized libraries, or ensure the production build emits non-empty JS assets) — never raise budget limits or skip the build.'
    );
  }

  if (includeRuntime) {
    out.push(
      `- RUNTIME ENTRYPOINT (non-UI features): when the declared runtime does not serve, fix the API or \`${resolvedFeature || 'specs/<active-feature>'}/runtime.json\`. Declaring Vite built-ins (\`vp dev\`, \`vite\`, \`vp preview\`), pointing \`runtime.json\` at an unlistened port, or deleting the project's existing \`dev\` script is forbidden. Expose a real API script (e.g. \`npm pkg set scripts.dev:api="tsx watch src/main.ts"\`) bound to the exact port exported by \`src/config/env.ts\` and matching \`runtime.json\`.`
    );
  }

  if (includeMissingDesigns) {
    out.push(
      `- MISSING DESIGN ARTIFACTS (UI features): when \`${designsRel}/\` lacks screen HTML, \`tokens.css\`, \`routes-manifest.json\` or its declared fixtures, GENERATE them. Local wireframe HTML is a valid fallback when Stitch is disabled. Wire \`tokens.css\` into the app stylesheet so \`getComputedStyle(document.documentElement)\` exposes every token. Never pass \`--tokens-only\` to silence visual verification.`
    );
  }

  if (includeContracts) {
    out.push(
      '- GHOST SELECTOR & CONTRACTS: add every declared `data-testid` / `id` / class selector from `routes-manifest.json` to the rendered component, declare any missing CSS classes in project stylesheets, and keep 1 exported component per file (Atomic Design). `routes-manifest.json` is human-owned; if the design genuinely differs, stop and ask instead of rewriting it.'
    );
  }

  if (includeVisual) {
    out.push(
      '- MISSING PLAYWRIGHT ASSETS: `bootstrap-project-env.sh` materializes `playwright.design.config.ts` and `tests/design/design-audit.spec.ts` when designs exist; keep them intact and never delete the visual gate.'
    );
    out.push(
      `- VISUAL MISMATCH (UI features): \`${designsRel}/<screen-id>.html\` IS the reference, not a suggestion. The golden screenshot is rendered from that HTML by \`render-design-goldens.mjs\` on every run, so a pixel or size difference means the app differs from that HTML — not that the golden is wrong. Read the master's HTML (text only; never read \`.png\` goldens) and port its structure, exact visible copy, surfaces, typography, spacing, and interactive states into the components. Inspect \`test-results/**/error-context.md\` for selector and dimension deltas. NEVER edit \`designs/**\` (sealed) or \`routes-manifest.json\` (human-owned).`
    );
  }

  if (includeTasks) {
    out.push(
      `- UNCHECKED TASKS: implement untagged tasks and mark each completed one ONLY via \`bash .specify/scripts/bash/mark-task-done.sh --id=T001\` — never edit \`tasks.md\` checkboxes directly. \`mark-task-done.sh\` requires a fresh green \`check-quality-gate.sh${scopeFlag}\` pass that postdates your last source edit, so re-run the quality gate first, then mark completed untagged tasks and print \`task id -> justification\`.`
    );
    out.push(
      '- NEVER TOUCH `[verify:<gate>]` TASKS: `reconcile-task-ledger.sh` derives them automatically from gate evidence on every iteration. If one is unchecked, fix the red gate it names — never the checkbox.'
    );
  }

  return `${out.join('\n')}\n`;
}

export function runBuildRepairBrief(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    writeOut = (text) => process.stdout.write(text),
    errLog = (line) => console.error(line),
  } = {}
) {
  let featureDir = '';
  let evidenceDir = '';
  let hasUiRaw = env.SPECIFY_HAS_UI ?? 'true';
  let scope = '';

  for (const arg of argv) {
    if (arg === '--help') {
      writeOut(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--feature-dir=')) {
      featureDir = arg.slice('--feature-dir='.length);
    } else if (arg.startsWith('--evidence-dir=')) {
      evidenceDir = arg.slice('--evidence-dir='.length);
    } else if (arg.startsWith('--has-ui=')) {
      hasUiRaw = arg.slice('--has-ui='.length);
    } else if (arg.startsWith('--scope=')) {
      scope = arg.slice('--scope='.length);
    } else {
      errLog(`Unknown option: ${arg}`);
      return 2;
    }
  }

  const parsedUi = parseBoolFlag(hasUiRaw);
  const hasUi = parsedUi === null ? true : parsedUi;

  const brief = buildRepairBrief({
    cwd,
    env,
    featureDir,
    evidenceDir,
    hasUi,
    scope,
  });

  writeOut(brief);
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
  process.exit(runBuildRepairBrief(process.argv.slice(2)));
}
