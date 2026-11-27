/**
 * Giskard Assistant VSCode Extension — Core: política de permisos declarativa
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 118 (port del esencia de OpenCode permission/policy.ts, versión MVP):
 * el workspace puede declarar reglas por tool en `.giskard/permissions.json`:
 *
 *   { "exec": "deny", "write_file": "ask", "web_search": "allow" }
 *
 * `deny` se aplica host-side (la tool NUNCA corre, con feedback al modelo);
 * `ask` fuerza la tarjeta aunque el modo sea auto; `allow` no omite el modo
 * existente (solo declara intención). Sin archivo → sin política (todo igual
 * que antes).
 */

import * as fs from 'fs';
import * as path from 'path';

export type PolicyEffect = 'allow' | 'ask' | 'deny';
export type ToolPolicy = Record<string, PolicyEffect>;

const POLICY_PATH = path.join('.giskard', 'permissions.json');
const CACHE_TTL_MS = 30 * 1000;

let cache: { root: string; at: number; policy: ToolPolicy | null } | null = null;

export function invalidatePolicyCache(): void {
    cache = null;
}

/** Parsea y valida el JSON de política; inválido → null (no explota). */
export function parsePolicy(raw: string): ToolPolicy | null {
    try {
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        const out: ToolPolicy = {};
        for (const [k, v] of Object.entries(data)) {
            if (v === 'allow' || v === 'ask' || v === 'deny') out[k.toLowerCase()] = v;
        }
        return out;
    } catch {
        return null;
    }
}

/** Carga la política del workspace (cache 30s). Sin archivo → null. */
export function loadPolicy(workspaceRoot: string | undefined): ToolPolicy | null {
    if (!workspaceRoot) return null;
    if (cache && cache.root === workspaceRoot && Date.now() - cache.at < CACHE_TTL_MS) {
        return cache.policy;
    }
    let policy: ToolPolicy | null = null;
    try {
        const file = path.join(workspaceRoot, POLICY_PATH);
        if (fs.existsSync(file)) policy = parsePolicy(fs.readFileSync(file, 'utf-8'));
    } catch {
        policy = null;
    }
    cache = { root: workspaceRoot, at: Date.now(), policy };
    return policy;
}

/**
 * Decisión para una acción: 'deny' | 'ask' | 'allow' | null (null = la
 * política no dice nada → sigue el modo existente del operador).
 */
export function policyDecision(policy: ToolPolicy | null, action: string): PolicyEffect | null {
    if (!policy) return null;
    return policy[(action || '').toLowerCase()] ?? null;
}

/** Mensaje de negación estándar (feedback al modelo + pill del operador). */
export function denialMessage(action: string): string {
    return (
        `⛔ '${action}' denegado por la política del workspace (.giskard/permissions.json). ` +
        'No reintentes esta tool: explicale al operador qué intentabas y pedile que ajuste la política si corresponde.'
    );
}
