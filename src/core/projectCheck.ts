/**
 * Giskard Assistant VSCode Extension — Core: detección del chequeo del proyecto
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 100: la tool `check` corre el chequeo NATIVO de cada ecosistema para
 * que el modelo pueda iterar (falla → lee el error → corrige → repite). Este
 * módulo es puro (sin `vscode`) para testearlo con node:test.
 *
 * Regla: sólo se ejecutan comandos fijos detectados por marcador de proyecto
 * o por extensión del archivo. El modelo NO puede inyectar comandos acá.
 */

export interface CheckPlan {
    /** Etiqueta legible (la que ve el usuario y el modelo). */
    label: string;
    command: string;
    args: string[];
}

export interface CheckProbe {
    /** Archivos presentes en la RAÍZ del workspace (nombres, sin './'). */
    rootFiles: string[];
    /** Archivo concreto a chequear (ruta relativa al workspace). */
    targetPath?: string;
    /** `scripts.lint` de package.json, si existe. */
    lintScript?: string | null;
}

function extOf(p: string): string {
    const m = /\.([a-z0-9]+)$/i.exec(p || '');
    return m ? m[1].toLowerCase() : '';
}

/** Expresión de exclusión para compileall (no recorrer venv/node_modules/target). */
const COMPILEALL_SKIP = '(^|/)(\\.venv|venv|node_modules|target|\\.git|dist|out)(/|$)';

/**
 * Elige el chequeo más fuerte y barato disponible. Prioridad: archivo concreto
 * → marcador de proyecto → null (el modelo debe usar `exec`).
 */
export function detectCheckPlan(probe: CheckProbe): CheckPlan | null {
    const files = new Set((probe.rootFiles || []).map((f) => String(f).replace(/^\.\//, '')));
    const has = (name: string) => files.has(name);
    const target = String(probe.targetPath || '').replace(/^\.\//, '');
    const e = extOf(target);
    const jsFamily = !target || e === 'js' || e === 'mjs' || e === 'cjs' || e === 'ts' || e === 'tsx';

    // 0) Si el proyecto declara su propio chequeo (scripts.lint), manda: es el
    // chequeo que el repo considera válido (tests, eslint, etc.).
    if (probe.lintScript && jsFamily) {
        return { label: 'npm run lint', command: 'npm', args: ['run', 'lint'] };
    }

    // 1) Archivo concreto: chequeo puntual del lenguaje.
    if (target) {
        if (e === 'ts' || e === 'tsx') {
            return has('tsconfig.json')
                ? { label: 'tsc --noEmit', command: 'npx', args: ['tsc', '--noEmit'] }
                : { label: `tsc --noEmit ${target}`, command: 'npx', args: ['tsc', '--noEmit', target] };
        }
        if (e === 'js' || e === 'mjs' || e === 'cjs') {
            return { label: `node --check ${target}`, command: 'node', args: ['--check', target] };
        }
        if (e === 'py') {
            // ast.parse valida sintaxis sin escribir __pycache__.
            return {
                label: `py_compile ${target}`,
                command: 'python3',
                args: ['-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())', target]
            };
        }
        if (e === 'rs') {
            return has('Cargo.toml')
                ? { label: 'cargo check', command: 'cargo', args: ['check', '--quiet'] }
                : {
                      label: `rustc --emit=metadata ${target}`,
                      command: 'rustc',
                      args: ['--edition', '2021', '--emit=metadata', '-o', '/dev/null', target]
                  };
        }
        if (e === 'go') {
            return has('go.mod')
                ? { label: 'go vet ./...', command: 'go', args: ['vet', './...'] }
                : { label: `go vet ${target}`, command: 'go', args: ['vet', target] };
        }
        if (e === 'json') {
            return {
                label: `json ${target}`,
                command: 'node',
                args: ['-e', 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))', target]
            };
        }
    }

    // 2) Sin archivo: chequeo del proyecto entero por marcador.
    if (has('Cargo.toml')) return { label: 'cargo check', command: 'cargo', args: ['check', '--quiet'] };
    if (has('go.mod')) return { label: 'go vet ./...', command: 'go', args: ['vet', './...'] };
    if (has('tsconfig.json')) return { label: 'tsc --noEmit', command: 'npx', args: ['tsc', '--noEmit'] };
    if (probe.lintScript) return { label: 'npm run lint', command: 'npm', args: ['run', 'lint'] };
    if (has('pyproject.toml') || has('setup.py')) {
        return {
            label: 'compileall',
            command: 'python3',
            args: ['-m', 'compileall', '-q', '-x', COMPILEALL_SKIP, '.']
        };
    }
    return null;
}
