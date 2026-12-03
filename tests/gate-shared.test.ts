import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { removeDir } from './helpers/fs';
import {
  PROTECTED_PATTERNS,
  SHARED_SCOPE_PATTERNS,
  isProtectedPath,
  isInScopePath,
  isSharedScopePath,
  resolveProjectRoot,
  resolveGitOwnership,
  listGitModifiedFiles,
  writeEvidenceWithHistory,
  detectFramework,
  detectProjectProfile,
} from '../scripts/gate-shared.mjs';

describe('gate-shared.mjs', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-shared-'));
  });

  afterEach(() => {
    removeDir(tempDir);
  });

  it('exposes canonical PROTECTED_PATTERNS and SHARED_SCOPE_PATTERNS', () => {
    expect(PROTECTED_PATTERNS).toContain('.specify/scripts/');
    expect(PROTECTED_PATTERNS).toContain('vite.config.ts');
    expect(PROTECTED_PATTERNS).toContain('tests/design/');
    expect(PROTECTED_PATTERNS).toContain('playwright.design.config.ts');
    expect(SHARED_SCOPE_PATTERNS).toContain('src/config/*');
    expect(SHARED_SCOPE_PATTERNS).toContain('src/app/layout.*');
  });

  it('matches protected, scoped, and shared paths accurately', () => {
    expect(isProtectedPath('.specify/scripts/bash/check-quality-gate.sh')).toBe(true);
    expect(isProtectedPath('tests/design/design-audit.spec.ts')).toBe(true);
    expect(isProtectedPath('src/features/billing/index.ts')).toBe(false);

    expect(isInScopePath('src/features/billing/ui/Card.tsx', 'src/features/billing')).toBe(true);
    expect(
      isInScopePath(
        'src/app/pricing/page.tsx',
        'src/features/pricing, src/app/pricing'
      )
    ).toBe(true);
    expect(isInScopePath('src/features/auth/login.ts', 'src/features/billing')).toBe(false);

    expect(isSharedScopePath('src/core/errors/AppError.ts')).toBe(true);
    expect(isSharedScopePath('src/config/env.ts')).toBe(true);
    expect(isSharedScopePath('src/config/nested/db.ts')).toBe(true);
    expect(isSharedScopePath('src/main.tsx')).toBe(true);
    expect(isSharedScopePath('src/app/layout.tsx')).toBe(true);
    expect(isSharedScopePath('src/features/other/view.tsx')).toBe(false);
  });

  it('resolves project root and distinguishes owned vs inherited git repos', () => {
    execFileSync('git', ['init', '-q'], { cwd: tempDir });

    const nestedProject = path.join(tempDir, 'subproject');
    const deepDir = path.join(nestedProject, 'src/features');
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(nestedProject, 'package.json'), '{"name":"sub"}', 'utf8');

    expect(fs.realpathSync(resolveProjectRoot(deepDir))).toBe(fs.realpathSync(nestedProject));

    const inherited = resolveGitOwnership(nestedProject);
    expect(inherited.gitOwned).toBe(false);
    expect(fs.realpathSync(inherited.gitToplevel)).toBe(fs.realpathSync(tempDir));

    execFileSync('git', ['init', '-q'], { cwd: nestedProject });
    const owned = resolveGitOwnership(nestedProject);
    expect(owned.gitOwned).toBe(true);
  });

  it('lists modified and untracked files from git status --porcelain', () => {
    execFileSync('git', ['init', '-q'], { cwd: tempDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tempDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tempDir });
    fs.writeFileSync(path.join(tempDir, 'tracked.ts'), 'export const a = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tempDir });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: tempDir });

    fs.writeFileSync(path.join(tempDir, 'tracked.ts'), 'export const a = 2;\n', 'utf8');
    fs.mkdirSync(path.join(tempDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'src/new.ts'), 'export const b = 1;\n', 'utf8');

    const files = listGitModifiedFiles(tempDir);
    expect(files).toContain('tracked.ts');
    expect(files).toContain('src/new.ts');
  });

  it('writes trailing-newline JSON evidence and appends history only on state change', () => {
    const outPath = path.join(tempDir, 'evidence', 'sample.json');

    writeEvidenceWithHistory(outPath, {
      gate: 'sample',
      status: 'failed',
      failure: { output: 'line 1' },
    });
    writeEvidenceWithHistory(outPath, {
      gate: 'sample',
      status: 'failed',
      failure: { output: 'line 99 changed' },
    });

    const raw = fs.readFileSync(outPath, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(raw);
    expect(parsed.previous_status).toBe('failed');

    const historyPath = path.join(tempDir, 'evidence', 'sample.history.jsonl');
    let lines = fs.readFileSync(historyPath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);

    writeEvidenceWithHistory(outPath, {
      gate: 'sample',
      status: 'passed',
    });
    lines = fs.readFileSync(historyPath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]).previous_status).toBe('failed');
  });

  it('detects framework and project profile accurately', () => {
    const nextDir = path.join(tempDir, 'next');
    fs.mkdirSync(nextDir, { recursive: true });
    fs.writeFileSync(path.join(nextDir, 'next.config.mjs'), 'export default {};\n', 'utf8');
    expect(detectFramework(nextDir)).toBe('next');
    expect(detectProjectProfile(nextDir)).toBe('fullstack');

    const apiDir = path.join(tempDir, 'api');
    fs.mkdirSync(apiDir, { recursive: true });
    fs.writeFileSync(
      path.join(apiDir, 'package.json'),
      JSON.stringify({ name: 'billing-api', dependencies: { express: '^5.0.0' } }),
      'utf8'
    );
    expect(detectFramework(apiDir)).toBe('vite');
    expect(detectProjectProfile(apiDir)).toBe('api');

    const vanillaDir = path.join(tempDir, 'vanilla');
    fs.mkdirSync(vanillaDir, { recursive: true });
    fs.writeFileSync(path.join(vanillaDir, 'index.html'), '<!doctype html>', 'utf8');
    expect(detectProjectProfile(vanillaDir)).toBe('vanilla');
  });
});
