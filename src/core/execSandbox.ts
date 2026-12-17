/**
 * Giskard Assistant VSCode Extension — Core: jaula de `exec`
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 108: `exec` corría con el cwd del workspace pero SIN jaula: el modelo
 * podía hacer `ls ../otro-proyecto` y leer lo que hubiera al lado (visto en
 * vivo con `../backend local`). El sandbox de archivos (`workspaceSandbox`) no
 * aplicaba a comandos.
 *
 * Solución: envolver el comando en bubblewrap. La raíz de la jaula sólo tiene
 * los directorios de sistema (ro), el workspace (rw), /tmp privado y un HOME
 * vacío. Los hermanos del workspace y el HOME real quedan invisibles.
 *
 * Puro y testeable: la disponibilidad de bwrap y de cada directorio se inyecta.
 */

import * as fs from 'fs';

export interface SandboxPlanInput {
    bin: string;
    args: string[];
    /** Directorio de trabajo (absoluto) que queda montado rw. */
    workspace: string;
    /** Ruta absoluta del binario bwrap, o null si no está instalado. */
    bwrapPath: string | null;
    /** Inyectable para tests; por defecto fs.existsSync. */
    exists?: (path: string) => boolean;
}

export type SandboxPlan = { command: string; args: string[] } | { error: string };

/** Directorios de sistema que la jaula expone en sólo lectura (si existen). */
const RO_DIRS = ['/usr', '/etc', '/run', '/sys', '/bin', '/sbin', '/lib', '/lib64', '/lib32'];

/** Busca bwrap en el PATH sin lanzar procesos (cacheable por el caller). */
export function findBwrap(envPath: string = process.env.PATH || ''): string | null {
    for (const dir of envPath.split(':')) {
        if (!dir) continue;
        const candidate = `${dir.replace(/\/+$/, '')}/bwrap`;
        try {
            if (fs.existsSync(candidate)) return candidate;
        } catch {
            /* sigue */
        }
    }
    return null;
}

/**
 * Construye el comando jaulado. Sin bwrap devuelve `{error}` (fail-closed):
 * el caller decide si aborta el exec o si el usuario desactivó el sandbox.
 */
export function buildSandboxExec(input: SandboxPlanInput): SandboxPlan {
    const exists = input.exists || ((p: string) => fs.existsSync(p));
    const ws = String(input.workspace || '').trim();
    if (!ws || !ws.startsWith('/')) {
        return { error: 'Workspace inválido para la jaula de exec.' };
    }
    if (!input.bwrapPath) {
        return {
            error:
                'El sandbox de comandos está activo pero falta bubblewrap (bwrap). ' +
                'Instalalo (ej.: pacman -S bubblewrap / apt install bubblewrap) o ' +
                'desactivá giskard-assistant.workspaceSandbox.'
        };
    }

    const args: string[] = [];
    for (const dir of RO_DIRS) {
        if (exists(dir)) args.push('--ro-bind', dir, dir);
    }
    args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
    // HOME vacío y escribible dentro de la jaula (npm/pip caches van ahí).
    args.push('--dir', '/home', '--dir', '/home/sandbox', '--setenv', 'HOME', '/home/sandbox');
    // Sólo el workspace, en su ruta real (los hermanos no se montan).
    args.push('--bind', ws, ws, '--chdir', ws);
    args.push('--unshare-pid', '--unshare-ipc', '--unshare-uts', '--die-with-parent');
    args.push('--', input.bin, ...input.args);

    return { command: input.bwrapPath, args };
}
