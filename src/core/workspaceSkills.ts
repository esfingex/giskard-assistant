/**
 * Giskard Assistant VSCode Extension — Core: skills del workspace
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 109: las skills instaladas en el workspace por gestores externos
 * (gaoyuan.skills-vscode, etc. — formato estándar SKILL.md con frontmatter)
 * deben ser visibles para el modelo conectado. Este módulo:
 *  1. escanea las carpetas estándar de skills del workspace activo,
 *  2. parsea el frontmatter (name + description, tolerante a rotos),
 *  3. arma un ÍNDICE compacto (nunca el cuerpo) que se inyecta en el system
 *     prompt del chat — el cuerpo completo lo lee el modelo on-demand vía
 *     tool bridge si la skill aplica (lazy, igual que OpenCode).
 *
 * Cache con TTL corto; el comando giskard-assistant.rescanWorkspaceSkills
 * lo invalida para refrescar sin reabrir el chat.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { estimateTokens } from './contextWindow';

export interface SkillEntry {
    name: string;
    description: string;
    /** Ruta relativa del SKILL.md (para que el modelo pueda leerla). */
    path: string;
}

/** Carpetas estándar, en orden de prioridad. */
export const SKILLS_FOLDERS = ['.agents/skills', '.claude/skills', '.cursor/skills', '.github/skills'];

/** Presupuesto del índice inyectado (tokens): el índice es barato o no va. */
export const INDEX_TOKEN_BUDGET = 400;

const CACHE_TTL_MS = 5 * 60 * 1000;

let cache: { root: string; at: number; entries: SkillEntry[] } | null = null;

export function invalidateSkillsCache(): void {
    cache = null;
}

/** Parsea frontmatter YAML mínimo (name/description) — sin dependencias. */
export function parseFrontmatter(raw: string): { name: string; description: string } | null {
    const text = raw.replace(/^\uFEFF/, '');
    if (!text.startsWith('---')) return null;
    const end = text.indexOf('\n---', 3);
    if (end < 0) return null;
    const block = text.slice(3, end);
    const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '');
    const name = unquote(block.match(/^name:\s*(.+)$/m)?.[1] ?? '');
    if (!name) return null;
    // descripción multi-línea: sólo la primera línea (el índice es compacto)
    const desc = unquote(block.match(/^description:\s*(.+)$/m)?.[1] ?? '')
        .split('\\n')[0]
        .slice(0, 200);
    return { name, description: desc };
}

/** Escanea el workspace y devuelve las skills válidas, ordenadas y dedup. */
export async function collectWorkspaceSkills(workspaceRoot: string): Promise<SkillEntry[]> {
    if (cache && cache.root === workspaceRoot && Date.now() - cache.at < CACHE_TTL_MS) {
        return cache.entries;
    }
    const entries: SkillEntry[] = [];
    const seen = new Set<string>();
    for (const folder of SKILLS_FOLDERS) {
        const dir = path.join(workspaceRoot, folder);
        if (!fs.existsSync(dir)) continue;
        // Wave 119: escaneo RECURSIVO (profundidad ≤3) — los gestores como
        // gaoyuan.skills-vscode instalan skills anidadas (p. ej.
        // ui-ux-pro-max-skill/.claude/skills/banner-design/SKILL.md).
        const skillFiles: string[] = [];
        walkSkillMds(dir, 0, skillFiles);
        for (const skillMd of skillFiles) {
            try {
                const parsed = parseFrontmatter(fs.readFileSync(skillMd, 'utf-8'));
                if (!parsed || seen.has(parsed.name)) continue;
                seen.add(parsed.name);
                entries.push({
                    name: parsed.name,
                    description: parsed.description,
                    path: path.relative(workspaceRoot, skillMd)
                });
            } catch {
                /* archivo roto → saltar, no romper el escaneo */
            }
        }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    cache = { root: workspaceRoot, at: Date.now(), entries };
    return entries;
}

/** Recolecta SKILL.md recursivamente con tope de profundidad. */
function walkSkillMds(dir: string, depth: number, out: string[]): void {
    if (depth > 5) return;
    let dirents: fs.Dirent[];
    try {
        dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const d of dirents) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) walkSkillMds(full, depth + 1, out);
        else if (d.name === 'SKILL.md') out.push(full);
    }
}

/** Arma el bloque de índice para el system prompt ('' si no hay skills). */
export function buildSkillsIndexPrompt(entries: SkillEntry[]): string {
    if (entries.length === 0) return '';
    const header =
        '## Skills del workspace (activas en .agents/skills/)\n' +
        'Antes de trabajar, evalúa si alguna aplica a la tarea. Si aplica, lee su SKILL.md completo y síguela.';
    const lines: string[] = [];
    let tokens = estimateTokens(header);
    let omitted = 0;
    for (const e of entries) {
        const line = `- ${e.name}: ${e.description || '(sin descripción)'} (${e.path})`;
        const cost = estimateTokens(line);
        if (tokens + cost > INDEX_TOKEN_BUDGET) {
            omitted++;
            continue;
        }
        tokens += cost;
        lines.push(line);
    }
    const tail = omitted > 0 ? `\n(índice truncado, ${omitted} skills omitidas)` : '';
    return header + '\n' + lines.join('\n') + tail;
}

/**
 * Bloque listo para inyectar en el system prompt del turno ('' = sin skills
 * o setting apagado). Cacheado: el escaneo corre una vez por TTL, no por turno.
 */
export async function skillsIndexForChat(): Promise<string> {
    try {
        const enabled = vscode.workspace.getConfiguration('giskard-assistant').get('workspaceSkills', true);
        if (!enabled) return '';
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!root) return '';
        const entries = await collectWorkspaceSkills(root);
        return buildSkillsIndexPrompt(entries);
    } catch {
        return ''; // las skills nunca deben tumbar un chat
    }
}
