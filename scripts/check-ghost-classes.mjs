#!/usr/bin/env node
// ==============================================================================
// check-ghost-classes.mjs — Ghost Classes Quality Gate (Zero-Dependency Native ESM)
// ==============================================================================

import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

const HELP_TEXT = `Usage: check-ghost-classes.sh [OPTIONS]

Options:
  --src-dir=<path>        Path to component source directory (default: src)
  --css-dir=<path>        Stylesheet root(s), repeatable or comma-separated (default: whole project)
  --style-engine=<engine> Override style engine (auto, tailwind, css-modules, unocss, panda, vanilla-extract, styled-components, emotion, css)
  --dry-run               Report violations without exiting with non-zero code
  --force                 Enforce static class check even if a dynamic style engine is detected
  --help                  Show this help message
`;

const DYNAMIC_ENGINES = [
  'tailwind',
  'tailwindcss',
  'css-modules',
  'modules',
  'unocss',
  'panda',
  'pandacss',
  'vanilla-extract',
  'styled-components',
  'emotion',
  'stylex',
  'css-in-js',
];

const CSS_SKIP_DIRS = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.output',
  '.specify',
];

const ALLOWED_TOKENS = new Set([
  'active',
  'is-done',
  'checked',
  'dimmed',
  'pending',
  'focus',
  'hover',
  'disabled',
  'empty',
  'error',
  'loading',
]);

function verifyTailwindWiring(cwd, absSrcDir) {
  const issues = [];
  const viteConfigs = [
    'vite.config.ts',
    'vite.config.js',
    'vite.config.mjs',
    'vite.config.cjs',
  ].map((f) => path.join(cwd, f));
  const postcssConfigs = [
    'postcss.config.js',
    'postcss.config.ts',
    'postcss.config.cjs',
    'postcss.config.mjs',
    '.postcssrc',
    '.postcssrc.json',
    '.postcssrc.js',
  ].map((f) => path.join(cwd, f));

  let bundlerWired = false;
  for (const vc of viteConfigs) {
    if (fs.existsSync(vc)) {
      const content = fs.readFileSync(vc, 'utf8');
      if (/@tailwindcss\/vite|tailwindcss/i.test(content)) {
        bundlerWired = true;
        break;
      }
    }
  }
  if (!bundlerWired) {
    for (const pc of postcssConfigs) {
      if (fs.existsSync(pc)) {
        const content = fs.readFileSync(pc, 'utf8');
        if (/tailwindcss|@tailwindcss\/postcss/i.test(content)) {
          bundlerWired = true;
          break;
        }
      }
    }
  }

  const findTailwindCss = (dir) => {
    if (!fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', '.git', 'dist'].includes(entry.name)) {
          const found = findTailwindCss(fullPath);
          if (found) return found;
        }
      } else if (entry.isFile() && entry.name.endsWith('.css')) {
        const content = fs.readFileSync(fullPath, 'utf8');
        if (/@import\s+["']tailwindcss["']|@tailwind\b|@theme\b/.test(content)) {
          return fullPath;
        }
      }
    }
    return null;
  };

  const cssFileWithTailwind = findTailwindCss(absSrcDir) || findTailwindCss(cwd);

  let appImportsCss = false;
  const entryCandidates = [
    path.join(absSrcDir, 'main.tsx'),
    path.join(absSrcDir, 'main.jsx'),
    path.join(absSrcDir, 'index.tsx'),
    path.join(absSrcDir, 'index.jsx'),
    path.join(absSrcDir, 'App.tsx'),
    path.join(absSrcDir, 'App.jsx'),
    path.join(cwd, 'index.html'),
  ];

  for (const entry of entryCandidates) {
    if (fs.existsSync(entry)) {
      const content = fs.readFileSync(entry, 'utf8');
      if (cssFileWithTailwind) {
        const cssBase = path.basename(cssFileWithTailwind);
        if (
          content.includes(cssBase) ||
          /\.css['"]/.test(content) ||
          /<link[^>]+rel=["']stylesheet["']/i.test(content)
        ) {
          appImportsCss = true;
          break;
        }
      } else if (/\.css['"]/.test(content) || /<link[^>]+rel=["']stylesheet["']/i.test(content)) {
        appImportsCss = true;
        break;
      }
    }
  }

  if (!bundlerWired) {
    issues.push(
      "Bundler missing Tailwind plugin: neither '@tailwindcss/vite' in vite.config.* nor 'tailwindcss' in postcss.config.* found."
    );
  }
  if (!cssFileWithTailwind) {
    issues.push(
      'No project stylesheet declares Tailwind directives (e.g. \'@import "tailwindcss";\' for v4 or \'@tailwind base;\' for v3).'
    );
  }
  if (!appImportsCss) {
    issues.push(
      'Application entrypoint (e.g. src/main.tsx, src/App.tsx, or index.html) does not import any CSS stylesheet.'
    );
  }

  return { isWired: issues.length === 0, issues };
}

export function runCheckGhostClasses(
  argv,
  {
    cwd = process.cwd(),
    log = (line) => console.log(line),
    errLog = (line) => console.error(line),
  } = {}
) {
  let srcDir = 'src';
  let dryRun = false;
  let force = false;
  let styleEngine = 'auto';
  const cssDirs = [];

  for (const arg of argv) {
    if (arg === '--help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (arg.startsWith('--src-dir=')) {
      srcDir = arg.slice('--src-dir='.length);
    } else if (arg.startsWith('--css-dir=')) {
      const entries = arg
        .slice('--css-dir='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      cssDirs.push(...entries);
    } else if (arg.startsWith('--style-engine=')) {
      styleEngine = arg.slice('--style-engine='.length);
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--force') {
      force = true;
    }
  }

  const resolveCwd = (p) => (path.isAbsolute(p) ? p : path.join(cwd, p));
  const absSrcDir = resolveCwd(srcDir);

  log('======================================================================');
  log('[GHOST CLASSES GATE] Checking for Undeclared CSS Classes');
  log('======================================================================');

  if (!fs.existsSync(absSrcDir) || !fs.statSync(absSrcDir).isDirectory()) {
    log(`ℹ️  Source directory '${srcDir}' not found; skipping ghost classes check.`);
    return 0;
  }

  const effectiveCssDirs = cssDirs.length > 0 ? cssDirs.map(resolveCwd) : [cwd];
  const engine = (styleEngine || 'auto').toLowerCase();

  if (!force) {
    if (engine === 'css' || engine === 'static') {
      // Explicitly requested static CSS verification
    } else if (engine !== 'auto') {
      if (engine === 'tailwind' || engine === 'tailwindcss') {
        const wiring = verifyTailwindWiring(cwd, absSrcDir);
        if (!wiring.isWired) {
          errLog(
            '❌ [STYLE WIRING VIOLATION]: Tailwind CSS explicitly configured, but the styling pipeline is disconnected:'
          );
          for (const issue of wiring.issues) errLog(`   - ${issue}`);
          errLog(
            '\nWithout complete bundler & stylesheet wiring, the browser will receive utility class names without any matching CSS rules!'
          );
          if (!dryRun) return 1;
        } else {
          log("ℹ️  [GHOST CLASSES GATE]: Style engine 'tailwind' explicitly configured.");
          log(
            '✓ Verified: Bundler plugin, Tailwind CSS directives, and application entrypoint are fully wired.'
          );
          log('ℹ️  Dynamic/scoped classes in use; skipping static CSS declaration checks.');
          log('\n✅ [GHOST CLASSES GATE PASSED]: tailwind active and properly wired.');
          return 0;
        }
      } else if (DYNAMIC_ENGINES.includes(engine)) {
        log(`ℹ️  [GHOST CLASSES GATE]: Style engine '${engine}' explicitly configured.`);
        log('ℹ️  Dynamic/scoped classes in use; skipping static CSS declaration checks.');
        log(`\n✅ [GHOST CLASSES GATE PASSED]: ${engine} active.`);
        return 0;
      }
    } else {
      let detectedEngine = '';
      let detectReason = '';

      const twConfigs = [
        'tailwind.config.js',
        'tailwind.config.ts',
        'tailwind.config.cjs',
        'tailwind.config.mjs',
      ];
      for (const cfg of twConfigs) {
        if (fs.existsSync(path.join(cwd, cfg))) {
          detectedEngine = 'Tailwind CSS';
          detectReason = `config file '${cfg}' found`;
          break;
        }
      }

      if (!detectedEngine) {
        const unoConfigs = ['uno.config.js', 'uno.config.ts', 'unocss.config.js', 'unocss.config.ts'];
        for (const cfg of unoConfigs) {
          if (fs.existsSync(path.join(cwd, cfg))) {
            detectedEngine = 'UnoCSS';
            detectReason = `config file '${cfg}' found`;
            break;
          }
        }
      }

      if (!detectedEngine) {
        const pandaConfigs = [
          'panda.config.js',
          'panda.config.ts',
          'panda.config.mjs',
          'panda.config.cjs',
        ];
        for (const cfg of pandaConfigs) {
          if (fs.existsSync(path.join(cwd, cfg))) {
            detectedEngine = 'Panda CSS';
            detectReason = `config file '${cfg}' found`;
            break;
          }
        }
      }

      const pkgPath = path.join(cwd, 'package.json');
      if (!detectedEngine && fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
          if (deps.tailwindcss || deps['@tailwindcss/vite'] || deps['@tailwindcss/postcss']) {
            detectedEngine = 'Tailwind CSS';
            detectReason = 'Tailwind CSS dependency in package.json';
          } else if (deps.unocss || deps['@unocss/vite'] || deps['@unocss/postcss']) {
            detectedEngine = 'UnoCSS';
            detectReason = 'UnoCSS dependency in package.json';
          } else if (deps['@pandacss/dev']) {
            detectedEngine = 'Panda CSS';
            detectReason = 'Panda CSS dependency in package.json';
          } else if (deps['@vanilla-extract/css'] || deps['@vanilla-extract/vite-plugin']) {
            detectedEngine = 'Vanilla Extract';
            detectReason = 'Vanilla Extract dependency in package.json';
          } else if (deps['styled-components']) {
            detectedEngine = 'Styled Components';
            detectReason = 'styled-components dependency in package.json';
          } else if (deps['@emotion/react'] || deps['@emotion/styled']) {
            detectedEngine = 'Emotion';
            detectReason = 'Emotion dependency in package.json';
          } else if (deps['@stylexjs/stylex']) {
            detectedEngine = 'StyleX';
            detectReason = 'StyleX dependency in package.json';
          }
        } catch {
          // ignore unreadable package.json
        }
      }

      const walkMatch = (dir, filePred) => {
        if (!fs.existsSync(dir)) return false;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (!['node_modules', '.git', 'dist'].includes(entry.name)) {
              if (walkMatch(fullPath, filePred)) return true;
            }
          } else if (entry.isFile() && filePred(entry.name, fullPath)) {
            return true;
          }
        }
        return false;
      };

      if (!detectedEngine) {
        const isTwCss = (name, full) =>
          name.endsWith('.css') &&
          /@import\s+["']tailwindcss["']|@tailwind\b|@theme\b/.test(fs.readFileSync(full, 'utf8'));
        if (effectiveCssDirs.some((d) => walkMatch(d, isTwCss)) || walkMatch(cwd, isTwCss)) {
          detectedEngine = 'Tailwind CSS';
          detectReason = 'Tailwind CSS @import or directive found in stylesheet';
        }
      }

      if (!detectedEngine) {
        const isCssModule = (name) => /\.module\.(css|scss|sass|less)$/.test(name);
        if (effectiveCssDirs.some((d) => walkMatch(d, isCssModule))) {
          detectedEngine = 'CSS Modules';
          detectReason = 'CSS Modules (*.module.css) files detected';
        }
      }

      if (!detectedEngine) {
        const isVe = (name) => name.endsWith('.css.ts');
        if (effectiveCssDirs.some((d) => walkMatch(d, isVe))) {
          detectedEngine = 'Vanilla Extract';
          detectReason = 'Vanilla Extract (*.css.ts) files detected';
        }
      }

      if (detectedEngine === 'Tailwind CSS') {
        const wiring = verifyTailwindWiring(cwd, absSrcDir);
        if (!wiring.isWired) {
          errLog(
            `❌ [STYLE WIRING VIOLATION]: Tailwind CSS detected in project (${detectReason}), but the styling pipeline is disconnected:`
          );
          for (const issue of wiring.issues) errLog(`   - ${issue}`);
          errLog(
            '\nWithout complete bundler & stylesheet wiring, the browser receives utility class names without any matching CSS rules!'
          );
          errLog(
            'Please connect Tailwind in vite.config.ts / postcss.config.js, import it in CSS, and load the stylesheet in your application entrypoint.'
          );
          if (!dryRun) return 1;
        } else {
          log(`ℹ️  [GHOST CLASSES GATE]: Tailwind CSS detected in project (${detectReason}).`);
          log(
            '✓ Verified: Bundler plugin, Tailwind CSS directives, and application entrypoint are fully wired.'
          );
          log(
            'ℹ️  Utility classes are generated dynamically by the active pipeline; skipping static CSS declaration checks.'
          );
          log('\n✅ [GHOST CLASSES GATE PASSED]: Tailwind CSS active and properly wired.');
          return 0;
        }
      } else if (detectedEngine) {
        log(`ℹ️  [GHOST CLASSES GATE]: ${detectedEngine} detected in project (${detectReason}).`);
        log('ℹ️  Dynamic/scoped classes in use; skipping static CSS declaration checks.');
        log(`\n✅ [GHOST CLASSES GATE PASSED]: ${detectedEngine} active.`);
        return 0;
      }
    }
  }

  // 1. Collect all CSS classes defined across project CSS files
  const definedClasses = new Set();
  const collectCssClasses = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!CSS_SKIP_DIRS.includes(entry.name)) {
          collectCssClasses(fullPath);
        }
      } else if (entry.isFile() && entry.name.endsWith('.css')) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const classRegex = /\.(-?[_a-zA-Z]+[_a-zA-Z0-9-]*)/g;
        let match;
        while ((match = classRegex.exec(content)) !== null) {
          definedClasses.add(match[1]);
        }
      }
    }
  };

  for (const dir of effectiveCssDirs) collectCssClasses(dir);

  // 2. Scan JSX/TSX files in srcDir for className occurrences
  let violations = 0;
  const scanJsxClasses = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.git' && entry.name !== 'dist') {
          scanJsxClasses(fullPath);
        }
      } else if (entry.isFile() && (entry.name.endsWith('.tsx') || entry.name.endsWith('.jsx'))) {
        if (entry.name.includes('.test.') || entry.name.includes('.spec.')) continue;
        const content = fs.readFileSync(fullPath, 'utf8');
        const classNameRegex =
          /className\s*=\s*(?:["']([^"']+)["']|\{`([^`]+)`\}|\{"([^"]+)"\}|\{'([^']+)'\})/g;
        let match;
        while ((match = classNameRegex.exec(content)) !== null) {
          const rawClassString = match[1] || match[2] || match[3] || match[4] || '';
          const cleanString = rawClassString.replace(/\$\{[^}]+\}/g, ' ');
          const tokens = cleanString
            .split(/\s+/)
            .map((t) => t.trim())
            .filter(Boolean);

          for (const token of tokens) {
            if (
              token.startsWith('$') ||
              token.includes('{') ||
              token.includes('}') ||
              token.includes(':')
            ) {
              continue;
            }
            if (!definedClasses.has(token) && !ALLOWED_TOKENS.has(token)) {
              log(
                `❌ [GHOST CLASS DETECTED]: Class '${token}' used in ${path.relative(cwd, fullPath)} is not defined in any CSS file.`
              );
              violations++;
            }
          }
        }
      }
    }
  };

  scanJsxClasses(absSrcDir);

  log(`✓ Total CSS classes declared in styles: ${definedClasses.size}`);

  if (violations > 0) {
    log(`\n❌ [GHOST CLASSES GATE FAILED]: ${violations} undeclared class(es) found in JSX.`);
    if (!dryRun) return 1;
  } else {
    log('\n✅ [GHOST CLASSES GATE PASSED]: All JSX classes have matching CSS declarations.');
  }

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
  process.exit(runCheckGhostClasses(process.argv.slice(2)));
}
