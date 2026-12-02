import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';
import { buildRepairBrief } from '../scripts/build-repair-brief.mjs';

describe('build-repair-brief.sh / build-repair-brief.mjs', () => {
  const scriptPath = path.resolve(__dirname, '../scripts/build-repair-brief.sh');
  let tempDir: string;
  let featureDir: string;
  let evidenceDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-brief-'));
    featureDir = path.join(tempDir, 'specs/001-billing');
    evidenceDir = path.join(featureDir, 'evidence');
    fs.mkdirSync(evidenceDir, { recursive: true });
  });

  afterEach(() => {
    removeDir(tempDir);
  });

  const writeEvidence = (name: string, payload: Record<string, unknown>) => {
    fs.writeFileSync(
      path.join(evidenceDir, name),
      `${JSON.stringify({ timestamp: '2026-12-02T10:00:00.000Z', ...payload }, null, 2)}\n`,
      'utf8'
    );
  };

  const seedCompleteDesigns = () => {
    const designsDir = path.join(featureDir, 'designs');
    fs.mkdirSync(designsDir, { recursive: true });
    fs.writeFileSync(path.join(designsDir, 'tokens.css'), ':root { --color-bg: #fff; }\n', 'utf8');
    fs.writeFileSync(path.join(designsDir, 'home.html'), '<main>Home</main>\n', 'utf8');
    fs.writeFileSync(
      path.join(designsDir, 'routes-manifest.json'),
      JSON.stringify({ screens: [{ id: 'home', route: '/', selector: 'main' }] }),
      'utf8'
    );
  };

  it('is executable, documents its options, and rejects unknown flags with exit 2', () => {
    const stats = fs.statSync(scriptPath);
    const executable = process.platform === 'win32' || (stats.mode & 0o111) > 0;
    expect(executable).toBe(true);

    const help = String(runBash(scriptPath, ['--help']));
    expect(help).toContain('Usage: build-repair-brief.sh');
    expect(help).toContain('--has-ui');
    expect(help).toContain('--scope');

    let exitCode = 0;
    try {
      runBash(scriptPath, ['--unknown-flag'], { stdio: 'pipe' });
    } catch (err: any) {
      exitCode = err.status;
    }
    expect(exitCode).toBe(2);
  });

  it('emits only visual-mismatch rules and error-context paths when only stitch-design failed', () => {
    seedCompleteDesigns();
    writeEvidence('quality-gate.json', { status: 'passed', tests_executed: 12 });
    writeEvidence('bundle-budget.json', { status: 'passed' });
    writeEvidence('contracts.json', { status: 'passed', screens_count: 1 });
    writeEvidence('stitch-design.json', {
      status: 'failed',
      tokens_count: 4,
      warnings: ['hero height delta: 48px'],
    });
    writeEvidence('tasks.json', { status: 'passed', tasks_total: 5, tasks_pending: 0 });

    const errCtx = path.join(tempDir, 'test-results/design-audit-home/error-context.md');
    fs.mkdirSync(path.dirname(errCtx), { recursive: true });
    fs.writeFileSync(errCtx, '# Page snapshot\n', 'utf8');

    const output = String(
      runBash(scriptPath, ['--has-ui=True', '--scope=src/features/billing'], { cwd: tempDir })
    );

    expect(output).toContain('specs/001-billing');
    expect(output).toContain('Quality Gate (passed)');
    expect(output).toContain('[VISUAL GATE FAILED]');
    expect(output).toContain('test-results/design-audit-home/error-context.md');
    expect(output).toContain('VISUAL MISMATCH');
    expect(output).toContain('IS the reference, not a suggestion');
    expect(output).toContain('render-design-goldens.mjs');
    expect(output).toContain('NEVER edit `designs/**`');
    expect(output).toContain('--scope=src/features/billing');

    // Zero irrelevant prompt bloat from passing or non-UI gates
    expect(output).not.toContain('RUNTIME ENTRYPOINT');
    expect(output).not.toContain('UNCHECKED TASKS:');
    expect(output).not.toContain('BUNDLE BUDGET:');
    expect(output).not.toContain('WHITESPACE IS NOT THE WORK');
  });

  it('emits missing-design wireframe guidance when UI designs are absent', () => {
    writeEvidence('contracts.json', { status: 'failed', screens_count: 0 });
    writeEvidence('stitch-design.json', { status: 'failed', tokens_count: 0 });

    const brief = buildRepairBrief({ cwd: tempDir, hasUi: true });

    expect(brief).toContain('MISSING DESIGN ARTIFACTS');
    expect(brief).toContain('wireframe HTML');
    expect(brief).not.toContain('RUNTIME ENTRYPOINT');
  });

  it('excludes all Stitch/UI/Playwright rules on headless runs (--has-ui=False)', () => {
    writeEvidence('quality-gate.json', {
      status: 'failed',
      failed_step: 'regression_tests',
      tests_executed: 0,
      checks: { regression_tests: 'failed', build: 'passed' },
      failure: { step: 'regression_tests', output: 'No test files found\nExiting with code 1' },
    });
    writeEvidence('runtime-entrypoint.json', {
      status: 'failed',
      metrics: {
        kind: 'http',
        command: 'npm run dev:api',
        port: 3000,
        reason: 'process exited before answering /health',
      },
    });
    writeEvidence('bundle-budget.json', { status: 'skipped' });
    writeEvidence('tasks.json', { status: 'passed', tasks_total: 4, tasks_pending: 0 });

    const output = String(runBash(scriptPath, ['--has-ui=False'], { cwd: tempDir }));

    expect(output).toContain('Headless / non-UI feature (`has_ui=false`)');
    expect(output).toContain('[QUALITY GATE FAILED]');
    expect(output).toContain('No test files found');
    expect(output).toContain('ZERO EXECUTED / FAILING TESTS');
    expect(output).toContain('[RUNTIME ENTRYPOINT FAILED]');
    expect(output).toContain('process exited before answering /health');
    expect(output).toContain('RUNTIME ENTRYPOINT (non-UI features)');

    // Strictly zero UI noise
    expect(output).not.toContain('VISUAL MISMATCH');
    expect(output).not.toContain('MISSING DESIGN ARTIFACTS');
    expect(output).not.toContain('GHOST SELECTOR');
    expect(output).not.toContain('render-design-goldens.mjs');
    expect(output).not.toContain('tokens.css');
  });

  it('splits pending implementation vs [verify:*] tasks directly from tasks.md', () => {
    seedCompleteDesigns();
    fs.writeFileSync(
      path.join(featureDir, 'tasks.md'),
      [
        '- [x] T001 Setup slice',
        '- [ ] T002 Implement invoice table',
        '- [ ] T040 [verify:quality] Full quality gate',
        '',
      ].join('\n'),
      'utf8'
    );
    writeEvidence('quality-gate.json', { status: 'passed', tests_executed: 6 });
    writeEvidence('tasks.json', {
      status: 'failed',
      reason: 'unchecked_tasks',
      tasks_total: 3,
      tasks_completed: 1,
      tasks_pending: 2,
    });

    const brief = buildRepairBrief({ cwd: tempDir, hasUi: true });

    expect(brief).toContain('1 implementation task(s), 1 `[verify:*]` gate-derived task(s)');
    expect(brief).toContain('[impl] line 2: - [ ] T002 Implement invoice table');
    expect(brief).toContain('[derived] line 3: - [ ] T040 [verify:quality] Full quality gate');
    expect(brief).toContain('mark-task-done.sh');
    expect(brief).toContain('NEVER TOUCH `[verify:<gate>]` TASKS');
    expect(brief).not.toContain('VISUAL MISMATCH');
    expect(brief).not.toContain('BUNDLE BUDGET:');
  });

  it('flags stale failed snapshots when *.history.jsonl has a newer passed entry and supports fallback mode', () => {
    // 1. Fallback when no failed evidence exists yet
    const fallbackHeadless = buildRepairBrief({ cwd: tempDir, hasUi: false });
    expect(fallbackHeadless).toContain('No `status: "failed"` artifact was recorded');
    expect(fallbackHeadless).toContain('check-dev-entrypoint.sh --require-contract');
    expect(fallbackHeadless).not.toContain('verify-stitch-design.sh');

    // 2. Stale snapshot detection via .history.jsonl
    writeEvidence('quality-gate.json', {
      timestamp: '2026-12-02T10:00:00.000Z',
      status: 'failed',
      failed_step: 'build',
    });
    fs.writeFileSync(
      path.join(evidenceDir, 'quality-gate.history.jsonl'),
      `${JSON.stringify({ timestamp: '2026-12-02T10:05:00.000Z', status: 'passed' })}\n`,
      'utf8'
    );

    const staleBrief = buildRepairBrief({ cwd: tempDir, hasUi: false });
    expect(staleBrief).toContain('STALE EVIDENCE NOTICE');
    expect(staleBrief).toContain('quality-gate.history.jsonl');
  });
});
