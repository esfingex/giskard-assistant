/**
 * Giskard Assistant VSCode Extension — Core: ejecución local de comandos
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 079: la extensión ya no delega `exec` al connector. backend local es
 * proveedor de modelos y dueño de sus propias políticas; correr un `pip
 * install` del chat no debería chocar con su allowlist. El comando corre en
 * el workspace, con cwd explícito, sin shell (args literales) y con timeout.
 */

import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { errMsg } from './errMsg';

export interface LocalExecResult {
    success: boolean;
    output?: string;
    error?: string;
}

export interface LocalExecOptions {
    cwd: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT = 128 * 1024;
/** Metacaracteres de shell: con shell:false no se interpretan, pero un
 *  comando con estos caracteres casi siempre es un error del modelo. */
const SHELL_META = /[|&;<>()`$\n\r]/;

/**
 * Separa "python stats.py --flag" en comando + args respetando comillas
 * simples y dobles. Se usa cuando el modelo manda todo en `command`.
 */
export function splitCommandLine(input: string): { command: string; args: string[] } {
    const text = String(input || '').trim();
    if (!text) return { command: '', args: [] };
    const out: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (/\s/.test(ch)) {
            if (current) {
                out.push(current);
                current = '';
            }
            continue;
        }
        current += ch;
    }
    if (current) out.push(current);
    return { command: out[0] || '', args: out.slice(1) };
}

/** Normaliza el par command/args que llega del webview. */
export function normalizeExec(
    command: string,
    args: string[]
): { command: string; args: string[]; error?: string } {
    let bin = String(command || '').trim();
    let argv = (Array.isArray(args) ? args : []).map((a) => String(a ?? ''));
    if (bin && /\s/.test(bin)) {
        const split = splitCommandLine(bin);
        bin = split.command;
        argv = split.args.concat(argv);
    }
    if (!bin) return { command: '', args: [], error: 'Comando vacío.' };
    if (SHELL_META.test(bin) || bin.includes(' '))
        return {
            command: bin,
            args: argv,
            error: `Comando inválido (metacaracteres de shell): ${bin}`
        };
    if (argv.some((a) => a.includes('\0')))
        return { command: bin, args: argv, error: 'Argumento inválido (NUL).' };
    // Wave 083: `bash -c "..."` reintroduce el shell que evitamos a propósito
    // (y fue el único camino por el que se ejecutó algo con `&&`). Se rechaza
    // con instrucción concreta: pasar el binario directo.
    const isShell = /^(bash|sh|zsh|dash|ksh)$/.test(bin);
    if (isShell && argv.some((a) => a === '-c' || a.startsWith('-c')))
        return {
            command: bin,
            args: argv,
            error:
                'No uses un shell intermedio: pasá el binario directo del entorno ' +
                '(ej.: ".venv/bin/pip install <paquete>", "npx <herramienta>"). ' +
                'Activar un entorno no hace falta si llamás a su binario.'
        };
    return { command: bin, args: argv };
}

/**
 * Wave 114: pistas accionables según la clase de fallo. El agente debe
 * reaccionar con autonomía (crear/usar venv, instalar deps, corregir
 * sintaxis) en vez de repetir el mismo comando o quedarse mirando el
 * traceback. Visto en vivo: exec con pdfplumber sin venv → el modelo no
 * supo qué hacer con el ModuleNotFoundError.
 */
export function execErrorHint(output: string): string | null {
    const mod = output.match(/ModuleNotFoundError: No module named '([^']+)'/);
    if (mod) {
        return (
            `Módulo '${mod[1]}' no está en el python del sistema. Opciones: ` +
            `(1) si existe .venv en el workspace, ejecutá .venv/bin/python; ` +
            `(2) crealo: uv venv && uv pip install ${mod[1]} y luego .venv/bin/python; ` +
            `(3) si no podés resolverlo, preguntale al operador antes de reintentar.`
        );
    }
    if (/SyntaxError|IndentationError/.test(output)) {
        return (
            'El código inline tiene error de sintaxis (¿comentario sin #, indentación ' +
            'mezclada?): corregí el código del comando y reenvialo; no lo repitas igual.'
        );
    }
    if (/externally-managed-environment|EXTERNALLY-MANAGED/i.test(output)) {
        return (
            'El python del sistema es gestionado por la distro (PEP 668): nada de pip ' +
            'global. Creá un venv (uv venv && uv pip install X) y ejecutá .venv/bin/python.'
        );
    }
    return null;
}

/**
 * Wave 128: ruteo automático de Python al venv del workspace. El modelo
 * llamó `python3` pelado pese a las reglas (leídas en voz alta) — la
 * disciplina no se enseña, se automatiza: si existe .venv/bin/python y el
 * comando es python pelado, se re-enruta. También detecta código `-c`
 * multi-línea sin indentación (bloques aplanados por el JSON) y lo
 * rechaza pidiendo archivo.
 */
export function routePython(
    command: string,
    args: string[],
    cwd: string | undefined
): { argv: string[]; notice?: string; error?: string } {
    const isPython = ['python', 'python3', 'python3.12'].includes(command);
    if (!isPython || !cwd) return { argv: [command, ...args] };

    // 1. código inline multi-línea con bloques aplanados → rechazo instructivo
    //    (abridor de bloque seguido de línea en columna 0 = indentación perdida)
    const ci = args.indexOf('-c');
    if (ci !== -1 && args[ci + 1]) {
        const code = args[ci + 1];
        const codeLines = code.split('\n');
        let flatBlock = false;
        for (let i = 0; i < codeLines.length - 1; i++) {
            if (!/^[ \t]*(with |for |def |if |while |class |elif |try:|else:|except )/.test(codeLines[i]))
                continue;
            const next = codeLines[i + 1];
            if (next.length > 0 && !/^[ \t]/.test(next)) {
                flatBlock = true;
                break;
            }
        }
        if (flatBlock) {
            return {
                argv: [],
                error:
                    'RECHAZADO: código Python inline con bloques llega sin indentación y tira ' +
                    'IndentationError. Procedimiento: (1) write_file a scratch/script.py con el ' +
                    'código COMPLETO e indentado, (2) ejecutá .venv/bin/python scratch/script.py. ' +
                    'Si un módulo falta: .venv/bin/pip install <modulo>.'
            };
        }
    }

    // 2. python pelado con venv disponible → re-enrutar al venv
    const venvPython = path.join(cwd, '.venv/bin/python3');
    if (fs.existsSync(venvPython) && !command.includes('.venv')) {
        return {
            argv: [venvPython, ...args],
            notice: `[wave 128] python re-enrutado al venv del workspace: ${venvPython}`
        };
    }
    return { argv: [command, ...args] };
}

/**
 * Ejecuta un comando local sin shell. Devuelve stdout+stderr combinado (con
 * tope) y falla con mensaje claro en ENOENT o timeout.
 */
export function runLocalCommand(
    command: string,
    args: string[],
    options: LocalExecOptions
): Promise<LocalExecResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxOutput = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    return new Promise((resolve) => {
        let output = '';
        let bytes = 0;
        let truncated = false;
        let settled = false;

        const finish = (result: LocalExecResult) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };

        let child;
        try {
            child = spawn(command, args, {
                cwd: options.cwd,
                shell: false,
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
            });
        } catch (err: unknown) {
            finish({ success: false, error: `No se pudo ejecutar '${command}': ${errMsg(err)}` });
            return;
        }

        const append = (chunk: Buffer) => {
            if (truncated) return;
            bytes += chunk.length;
            if (bytes > maxOutput) {
                output += chunk.subarray(0, Math.max(0, maxOutput - (bytes - chunk.length))).toString('utf8');
                output += '\n… [salida recortada]';
                truncated = true;
                return;
            }
            output += chunk.toString('utf8');
        };

        child.stdout?.on('data', append);
        child.stderr?.on('data', append);

        const timer = setTimeout(() => {
            try {
                child.kill('SIGKILL');
            } catch {
                /* ya terminó */
            }
            finish({
                success: false,
                output,
                error: `Timeout: el comando superó ${Math.round(timeoutMs / 1000)}s`
            });
        }, timeoutMs);

        child.on('error', (err: unknown) => {
            clearTimeout(timer);
            const hint =
                String((err as { code?: string })?.code ?? '') === 'ENOENT'
                    ? `No se encontró '${command}' en PATH. Instalalo o usá la ruta completa.`
                    : errMsg(err) || String(err);
            finish({ success: false, output, error: hint });
        });

        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) finish({ success: true, output });
            // Wave 114: hint accionable según la clase de fallo
            const hint = execErrorHint(output);
            finish({
                success: false,
                output,
                error: `Salió con código ${code}` + (hint ? ` — ${hint}` : '')
            });
        });
    });
}

/** Cwd por defecto: raíz del workspace si existe y es un path válido. */
export function resolveExecCwd(workspaceRoot: string | undefined): string {
    if (!workspaceRoot) return process.cwd();
    return path.resolve(workspaceRoot);
}
