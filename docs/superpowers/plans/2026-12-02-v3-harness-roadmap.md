# v3 Harness Evolution Roadmap & Step 1 Implementation Plan

**Goal:** Evolucionar el arnés determinista de `viteplus-stitch` hacia una arquitectura más mantenible, rápida y resistente al *prompt bloat*, manteniendo intactas todas las garantías anti-cheating, contratos de CLI y compatibilidad hacia atrás con Spec Kit.

**Contexto:** El análisis arquitectónico sobre `v2.2.18` (~13.1k líneas entre Bash, YAML y plantillas) identificó que las mayores fortalezas del proyecto residen en sus contratos verificables por máquina (`evidence/*.json`, `mark-task-done.sh`, `repair-loop-guard.sh`, `check-blast-radius.sh`), mientras que sus mayores cuellos de botella operativos son la deuda acumulada en Bash + `node -e` inline, los parches alrededor del motor de expresiones de Spec Kit, el crecimiento de prompts monolíticos de reparación y la re-ejecución redundante de gates pesados.

---

## Hoja de Ruta General (4 Pasos)

### Paso 1: Migrar el núcleo lógico de `.sh` a módulos `.mjs` (Node nativo, cero build) *(Completado en `refactor/mjs-gate-core`)*

- **Qué resuelve:**
  - Elimina miles de líneas de Bash frágil y bloques `node -e '...'` embebidos donde una comilla simple o una diferencia entre GNU/BSD `sed`/`awk` rompe la ejecución en caliente.
  - Centraliza constantes y utilidades críticas (`PROTECTED_PATTERNS`, `SHARED_SCOPE_PATTERNS`, resolución de raíz Git, autodetección de `FEATURE_DIR`, escritura append-only de `evidence/*.json` + `*.history.jsonl`, detección de framework y perfil) en una única fuente de verdad (`scripts/gate-shared.mjs`).
  - Permite testear unitariamente la lógica interna desde Vitest con `import` directo en milisegundos, en lugar de levantar decenas de subprocesos `bash` + `node`.
  - Mejora la portabilidad real en Windows sin depender de matices de Git Bash/WSL para parsing y reglas de negocio.
- **Diseño y alcance inicial:**
  - Conservar los archivos `.sh` como wrappers ligeros compatibles con `workflow.yml`, `extensions.yml` y proyectos ya instalados.
  - Conservar el bootstrap remoto puro en `scripts/install.sh` (para que `curl ... | bash` y `--zip` descarguen/desempaqueten el bundle antes de invocar Node) delegando toda la instalación local e idempotencia a `scripts/install-bundle.mjs`.
  - Migrar primero el núcleo compartido y los tres scripts de mayor impacto y tamaño:
    1. `scripts/gate-shared.mjs` (constantes y primitivas compartidas)
    2. `scripts/check-blast-radius.mjs` + wrapper `scripts/check-blast-radius.sh`
    3. `scripts/check-quality-gate.mjs` + wrapper `scripts/check-quality-gate.sh`
    4. `scripts/install-bundle.mjs` + wrapper `scripts/install.sh`
  - Registrar los nuevos módulos requeridos en tiempo de ejecución dentro de `REQUIRED_MODULES` en `scripts/check-bundle-preflight.sh` y distribuirlos desde el instalador hacia `.specify/scripts/bash/`.
- **Tradeoff:** Esfuerzo inicial de migración incremental; conviene migrar por lotes verificados por la suite E2E existente antes de abordar el resto de scripts secundarios (`verify-stitch-design.sh`, `check-dev-entrypoint.sh`, `emit-telemetry.sh`, etc.).

---

### Paso 2: Prompt de reparación dinámico basado en evidencia *(Completado en `refactor/mjs-gate-core`)*

- **Qué resuelve:**
  - Corta el *prompt accretion* y el efecto *Lost in the Middle* en `repair_agent` (`workflow.yml`), que antes inyectaba ~100 líneas con todas las casuísticas históricas a la vez (UI, API headless, dependencias, selectores fantasma, mismatch visual, ledger de tareas) en cada intento.
  - Mejora la adherencia de modelos rápidos/económicos (`implement_model`) al entregarles el directorio activo ya resuelto, los gates ya en verde que no deben romper, el tail exacto de fallo y únicamente las cláusulas del playbook aplicables a los gates en `failed` y al perfil (`has_ui`).
- **Implementación realizada:**
  - Creado `scripts/build-repair-brief.mjs` + wrapper `scripts/build-repair-brief.sh` (registrados en `install-bundle.mjs` y `check-bundle-preflight.sh`).
  - Añadido el paso determinista `build_repair_brief` previo a `repair_agent` dentro de `repair_gates_loop` en `workflows/viteplus-stitch/workflow.yml`, reduciendo el prompt estático a las reglas universales e interpolando `{{ steps.build_repair_brief.output.stdout }}`.
  - Cubierto con suite dedicada `tests/build-repair-brief.test.ts` validando aislamiento UI vs headless, extracción de tails/tareas pendientes y modo fallback seguro.
- **Tradeoff:** Añade un pequeño paso determinista (~20ms en Node) al bucle `repair_gates`, con cero coste de tokens y una reducción drástica del ruido enviado al agente.

---

### Paso 3: Caché de gates por fingerprint de árbol *(Completado en `refactor/mjs-gate-core`)*

- **Qué resuelve:**
  - Elimina la triple ejecución de builds, suites de test y Playwright sobre exactamente el mismo árbol de código entre:
    1. Hooks `after_implement` en `.specify/extensions.yml`
    2. Pasos `gate_quality` / `gate_bundle` / `gate_contracts` / `gate_visual_check` (y `recheck_*`) en `workflow.yml`
    3. Re-ejecución independiente en `verify` (`AUDITOR.md`)
- **Implementación realizada:**
  - Añadido `computeTreeFingerprint` + `readGateCache` / `writeGateCache` / `clearGateCache` en `scripts/gate-shared.mjs`: calcula SHA-256 sobre `HEAD`, `git status -z`, `git diff --binary`, contenido de untracked y marcadores `node_modules/.package-lock.json`, excluyendo estado volátil (`evidence/**`, `tasks.md`, `dist/**`, `.specify/.gate-cache/**`, `tests/design/__snapshots__/**`).
  - Verificación dual anti-tampering: un cache hit exige coincidencia simultánea entre `evidence/<gate>.json` (`status: "passed"`, `tree_fingerprint`) y `.specify/.gate-cache/<gate>.json` (incluyendo hash de parámetros/flags y limpiado automáticamente ante cualquier fallo), refrescando el `mtime`/`timestamp` del artefacto para mantener compatibilidad total con `mark-task-done.sh`.
  - Integrado con flag `--no-cache` (y `SPECIFY_NO_GATE_CACHE=1`) en `check-quality-gate.mjs`, `check-bundle-budget.mjs`, `check-contracts.mjs` y `verify-stitch-design.mjs` (dejando fuera deliberadamente `check-dev-entrypoint.mjs` por depender de procesos/puertos vivos).
- **Tradeoff:** Nunca cachea fallos (`failed`) ni `gate_runtime`, garantizando que correcciones de entorno (`npm install`, liberación de puertos) surtan efecto de inmediato sin `--no-cache`.

---

### Paso 4: Fijar `FEATURE_DIR` explícitamente al inicio del run *(Completado en `refactor/mjs-gate-core`)*

- **Qué resuelve:**
  - Elimina el fallback silencioso `find specs -mindepth 1 -maxdepth 1 -type d | sort -r | head -n 1` repartido por scripts y pasos del workflow, que asumía numeración secuencial monotónica y apuntaba a la feature equivocada en repositorios multi-feature o ramas paralelas.
- **Implementación realizada:**
  - Creado `scripts/pin-feature.mjs` + wrapper `scripts/pin-feature.sh` (registrados en `install-bundle.mjs` y `check-bundle-preflight.sh`) e integrado el paso `pin_feature` tras `specify` en `workflow.yml` (con snapshot previo en `preflight` e input opcional `feature_dir`).
  - Centralizada la precedencia determinista en `inspectActiveFeatureResolution` / `resolveActiveFeatureDir` (`gate-shared.mjs`): flag CLI `--feature-dir` → `SPECIFY_FEATURE_DIR` / `FEATURE_DIR` → `.specify/.active-feature` → `.specify/feature.json` → directorio único en `specs/` → coincidencia única con la rama Git actual (`git symbolic-ref --short HEAD`).
  - Cuando coexisten múltiples carpetas en `specs/` sin desambiguador válido, todos los gates y `pin-feature` fallan explícitamente con `exit 2` y un diagnóstico accionable en lugar de adivinar por orden alfabético.
- **Tradeoff:** Exige que ejecuciones manuales de scripts en repositorios con múltiples carpetas bajo `specs/` pasen `--feature-dir`, estén en la rama de la feature o hayan fijado la sesión con `pin-feature.sh --set=specs/<feature>`.

---

## Plan de Ejecución Detallado — Paso 1

### Restricciones Globales (Innegociables)

- Cero debilitamiento de reglas de calidad, anti-tampering, blast radius o conteo de tests ejecutados.
- Compatibilidad 100% con invocaciones existentes (`bash .specify/scripts/bash/check-quality-gate.sh ...`, `bash .specify/scripts/bash/check-blast-radius.sh ...`, `bash scripts/install.sh ...` y `curl ... | bash`).
- Mantener paridad exacta de códigos de salida (`0`, `1`, `2`), mensajes clave esperados por operadores/tests y formato de `evidence/*.json` + `*.history.jsonl` (incluyendo salto de línea final requerido por Oxfmt).
- Sincronización estricta entre `scripts/install.sh` / `scripts/install-bundle.mjs` y `scripts/check-bundle-preflight.sh` (`REQUIRED_MODULES`).

### Tareas de Implementación

- [x] **Tarea 0:** Crear rama `refactor/mjs-gate-core` y documentar hoja de ruta v3.
- [x] **Tarea 1:** Crear `scripts/gate-shared.mjs` con `PROTECTED_PATTERNS`, `SHARED_SCOPE_PATTERNS`, resolución de proyecto/Git, escritura append-only de evidencias y detección de framework/perfil, más suite unitaria `tests/gate-shared.test.ts`.
- [x] **Tarea 2:** Migrar `check-blast-radius` a `scripts/check-blast-radius.mjs` dejando `scripts/check-blast-radius.sh` como wrapper ligero; validar `tests/check-blast-radius.test.ts`, `tests/bootstrap-tooling-invariant.test.ts` y `tests/gate-integrity.test.ts`.
- [x] **Tarea 3:** Migrar `check-quality-gate` a `scripts/check-quality-gate.mjs` dejando `scripts/check-quality-gate.sh` como wrapper ligero; actualizar tests acoplados a sintaxis Bash interna y validar `tests/check-quality-gate.test.ts` y `tests/gate-protected-formatting.test.ts`.
- [x] **Tarea 4:** Extraer la lógica local de `scripts/install.sh` a `scripts/install-bundle.mjs` preservando la descarga remota (`--zip`, `--release`, `curl | bash`) en Bash; actualizar `scripts/check-bundle-preflight.sh` y validar `tests/install-e2e.test.ts`, `tests/check-bundle-preflight.test.ts`, `tests/workflow-integrity.test.ts` y `tests/manifest.test.ts`.
- [x] **Tarea 5 (Opción B — Scripts secundarios):** Migrar los 14 scripts secundarios que embebían/invocaban Node a módulos `.mjs` nativos cero-dependencias (`emit-telemetry`, `check-dev-entrypoint`, `bootstrap-project-env`, `check-bundle-budget`, `check-contracts`, `verify-stitch-design`, `check-ghost-classes`, `check-design-artifacts`, `check-tasks-complete`, `check-verification-verdict`, `mark-task-done`, `reconcile-task-ledger`, `reopen-repair`, `watch-run`), dejando en Bash únicamente los 6 scripts 100% shell (`check-bundle-preflight.sh`, `install.sh` remoto, `build-release.sh`, `design-seal.sh`, `check-env-config.sh`, `repair-loop-guard.sh`).
- [x] **Tarea 6:** Verificación integral con Vitest sobre las 39 suites del repositorio y registro arquitectónico en Engram.
