import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runBash } from './helpers/bash';
import { removeDir } from './helpers/fs';

/**
 * Reopening a finished run is four steps in the right order, and getting one wrong
 * is how a stale `verification.json` certifies code nobody audited. A real run
 * reached `completed` with a verdict of `pass` and then failed a stricter visual
 * gate: `resume` refused (completed is terminal), the ledger still showed
 * `[verify:design]` ticked, and the old verdict was still on disk.
 *
 * These tests pin the refusals (a live run, a green run) and the three effects
 * (ledger reconciled, verdict moved aside, state rewound).
 */
describe('reopen-repair.sh', () => {
  const scriptPath = path.resolve(__dirname, '../scripts/reopen-repair.sh');
  let dir: string;

  const WORKFLOW = [
    'workflow:',
    '  id: demo',
    'steps:',
    '  - id: guardrails',
    '    type: prompt',
    '  - id: implement',
    '    type: if',
    '    then:',
    '      - id: implement-auto',
    '        type: shell',
    '  - id: gate_quality',
    '    type: shell',
    '  - id: repair_gates',
    '    type: if',
    '  - id: verify',
    '    type: prompt',
    '',
  ].join('\n');

  const writeState = (status: string, index: number, step: string): void => {
    fs.writeFileSync(
      path.join(dir, '.specify/workflows/runs/r1/state.json'),
      JSON.stringify(
        { run_id: 'r1', workflow_id: 'demo', status, current_step_index: index, current_step_id: step },
        null,
        2
      ) + '\n',
      'utf8'
    );
  };

  const readState = (): any =>
    JSON.parse(fs.readFileSync(path.join(dir, '.specify/workflows/runs/r1/state.json'), 'utf8'));

  const writeEvidence = (name: string, status: string): void => {
    const target = path.join(dir, 'specs/001-x/evidence', `${name}.json`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify({ status }) + '\n', 'utf8');
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reopen-repair-'));
    fs.mkdirSync(path.join(dir, '.specify/workflows/runs/r1'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.specify/scripts/bash'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.specify/workflows/runs/r1/workflow.yml'), WORKFLOW, 'utf8');
    fs.mkdirSync(path.join(dir, 'specs/001-x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs/001-x/tasks.md'), '- [x] T001\n', 'utf8');
  });

  afterEach(() => {
    removeDir(dir);
  });

  const run = (args: string[] = []): { status: number; out: string } => {
    try {
      const out = runBash(scriptPath, args, { cwd: dir, stdio: 'pipe' }) as string;
      return { status: 0, out };
    } catch (error: any) {
      return {
        status: typeof error.status === 'number' ? error.status : 1,
        out: `${error.stdout ?? ''}${error.stderr ?? ''}`,
      };
    }
  };

  it('documents itself', () => {
    const { status, out } = run(['--help']);
    expect(status).toBe(0);
    expect(out).toContain('Usage: reopen-repair.sh');
    expect(out).toContain('--dry-run');
  });

  it('refuses to rewind a run that is still running', () => {
    writeState('running', 12, 'implement');
    writeEvidence('quality-gate', 'failed');

    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain('still running');
    expect(readState().status).toBe('running');
  });

  it('refuses when every gate is green', () => {
    writeState('completed', 30, 'gate_verdict_final');
    writeEvidence('quality-gate', 'passed');
    writeEvidence('stitch-design', 'passed');

    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain('Nothing to repair');
    expect(readState().status).toBe('completed');
  });

  it('treats "skipped" as not red, and a failed gate as red', () => {
    writeState('completed', 30, 'gate_verdict_final');
    writeEvidence('bundle-budget', 'skipped');
    writeEvidence('stitch-design', 'failed');

    const { status, out } = run();
    expect(status).toBe(0);
    expect(out).toContain('stitch-design: failed');
    expect(out).not.toContain('bundle-budget: skipped');
  });

  it('rewinds to repair_gates, moves the verdict aside and leaves evidence untouched', () => {
    writeState('completed', 30, 'gate_verdict_final');
    writeEvidence('stitch-design', 'failed');
    writeEvidence('quality-gate', 'passed');
    const verdict = path.join(dir, 'specs/001-x/evidence/verification.json');
    fs.writeFileSync(verdict, JSON.stringify({ verdict: 'pass' }) + '\n', 'utf8');
    const report = path.join(dir, 'specs/001-x/VERIFICATION_REPORT.md');
    fs.writeFileSync(report, 'VERDICT: PASS\n', 'utf8');

    const { status, out } = run();
    expect(status).toBe(0);
    expect(out).toContain('rewind to: [3] repair_gates');

    const state = readState();
    expect(state.status).toBe('failed');
    expect(state.current_step_index).toBe(3);
    expect(state.current_step_id).toBe('repair_gates');

    // The stale verdict can no longer certify anything, but it is kept for audit.
    expect(fs.existsSync(verdict)).toBe(false);
    expect(fs.existsSync(report)).toBe(false);
    expect(fs.readdirSync(path.join(dir, 'specs/001-x/evidence')).some((f) => f.startsWith('verification.json.stale-'))).toBe(true);

    // Evidence is read, never rewritten.
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'specs/001-x/evidence/stitch-design.json'), 'utf8')).status).toBe('failed');
    // A backup of the state exists.
    expect(fs.readdirSync(path.join(dir, '.specify/workflows/runs/r1')).some((f) => f.startsWith('state.json.bak-'))).toBe(true);
  });

  it('finds the step in the engine-re-serialised snapshot (no indentation)', () => {
    // The run copy is written by the engine, not by us: a real one had top-level
    // steps at column 0 while the bundle source indents them by two spaces. Hardcoding
    // the indent made the script refuse a valid run.
    const compact = WORKFLOW.split('\n')
      .map((line) => (line.startsWith('  - id: ') ? line.slice(2) : line))
      .join('\n');
    fs.writeFileSync(path.join(dir, '.specify/workflows/runs/r1/workflow.yml'), compact, 'utf8');
    writeState('completed', 30, 'gate_verdict_final');
    writeEvidence('stitch-design', 'failed');

    const { status, out } = run(['--dry-run']);
    expect(status).toBe(0);
    expect(out).toContain('rewind to: [3] repair_gates');
  });

  it('changes nothing on --dry-run', () => {
    writeState('completed', 30, 'gate_verdict_final');
    writeEvidence('stitch-design', 'failed');
    const verdict = path.join(dir, 'specs/001-x/evidence/verification.json');
    fs.writeFileSync(verdict, JSON.stringify({ verdict: 'pass' }) + '\n', 'utf8');

    const { status, out } = run(['--dry-run']);
    expect(status).toBe(0);
    expect(out).toContain('Dry run');
    expect(readState().status).toBe('completed');
    expect(readState().current_step_index).toBe(30);
    expect(fs.existsSync(verdict)).toBe(true);
  });

  it('fails cleanly when the target step is not in the workflow', () => {
    writeState('completed', 30, 'gate_verdict_final');
    writeEvidence('stitch-design', 'failed');

    const { status, out } = run(['--step=nope']);
    expect(status).toBe(1);
    expect(out).toContain('is not a top-level step');
  });
});
