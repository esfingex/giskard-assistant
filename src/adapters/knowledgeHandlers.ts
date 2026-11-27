/**
 * Giskard Assistant VSCode Extension — Adapter: Knowledge Handlers
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extracted from chatWebview.ts (v4.3.0 decomposition, wave 5).
 * Surfaced knowledge capabilities: agent skills listing and Graphify LTM indexing.
 */

import * as vscode from 'vscode';
import {
    GiskardResponse,
    fetchWithTimeout,
    getClientId,
    getConnectorUrl,
    getExclusionPatterns
} from '../core/api';
import { ConnectionStore } from '../core/connectionStore';
import { errMsg } from '../core/errMsg';

export interface KnowledgeContext {
    view?: vscode.WebviewView;
    store: ConnectionStore;
}

export async function fetchSkills(ctx: KnowledgeContext): Promise<void> {
    const view = ctx.view;
    if (!view) return;
    const connectorUrl = getConnectorUrl();
    const giskardConn = ctx.store.getActiveLocal();
    const isGiskardActive = Boolean(
        giskardConn && (giskardConn.tag === 'giskard-sys' || giskardConn.url.includes(':3500'))
    );

    try {
        view.webview.postMessage({
            type: 'streamToken',
            token: '\n\n🎯 [Agent Skills]: Consultando habilidades registradas en giskard-sys y workspace...'
        });

        const res = await fetchWithTimeout(
            `${connectorUrl}/agents`,
            {
                headers: { 'X-Client-Id': getClientId() }
            },
            10000
        ).catch(() => null);

        let skillsText = '\n✅ [Habilidades Estándar del Agente]:\n';
        skillsText += ' • 🛠️ **web_search** (Búsqueda Técnica Web)\n';
        skillsText += ' • 💻 **exec_shell** (Ejecución Enjaulada RTK)\n';
        skillsText += ' • 📄 **read_file / write_file** (Lectura/Escritura de Archivos)\n';
        skillsText += ' • 📝 **diff_apply** (Edición In-Place de Código)\n';

        skillsText += '\n🔒 [Habilidades Exclusivas del Backend giskard-sys (Puerto 3500)]:\n';
        if (isGiskardActive || (res && res.ok)) {
            skillsText += ' • 🕸️ **graphify_ltm** (Grafo de Conocimiento Persistente LTM — Activo ✅)\n';
            skillsText += ' • 🧠 **giskard_bcf** (Memoria BCF nativa de giskard-sys — Activo ✅)\n';
        } else {
            skillsText +=
                ' • 🕸️ **graphify_ltm** (Grafo de Conocimiento LTM — ⚠️ Requiere giskard-sys backend)\n';
            skillsText +=
                ' • 🧠 **giskard_bcf** (Memoria BCF nativa de giskard-sys — ⚠️ Requiere giskard-sys backend)\n';
        }

        if (res && res.ok) {
            const agents = (await res.json().catch(() => null)) as Array<{
                name?: string;
                skills?: string[];
            }> | null;
            if (Array.isArray(agents) && agents.length > 0) {
                skillsText += '\n🤖 [Agentes Registrados en giskard-sys]:\n';
                agents.forEach((ag) => {
                    skillsText += ` • **${ag.name}**: ${(ag.skills || []).join(', ')}\n`;
                });
            }
        }

        view.webview.postMessage({ type: 'streamToken', token: skillsText });
        view.webview.postMessage({ type: 'streamComplete' });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'streamError', error: `Skills error: ${errMsg(err)}` });
    }
}

export async function runGraphify(ctx: KnowledgeContext): Promise<void> {
    const view = ctx.view;
    if (!view) return;
    const folders = vscode.workspace.workspaceFolders;
    const targetPath = folders && folders.length > 0 ? folders[0].uri.fsPath : './';
    const projectName = targetPath.split(/[\\/]/).filter(Boolean).pop() || '';
    const connectorUrl = getConnectorUrl();

    try {
        // Wave 021/026: las exclusiones activas (store + files.exclude +
        // search.exclude) gobiernan el índice LTM. giskard-sys matchea por
        // SEGMENTO literal (map.rs:458): patrones con globs (`*.log`,
        // `**/x/**`) NO pueden aplicarse en el índice — se separan, no se
        // envían y se avisa, en lugar de prometer exclusión imposible.
        const patterns = getExclusionPatterns();
        const globRe = /[*?[\]{}]/;
        const indexable = patterns.filter((p) => !globRe.test(p));
        const notIndexable = patterns.filter((p) => globRe.test(p));

        view.webview.postMessage({
            type: 'streamToken',
            token: '\n\n🕸️ [Graphify LTM]: Indexando estructura del proyecto y construyendo grafo de conocimiento...'
        });

        if (notIndexable.length > 0) {
            const shown = notIndexable.slice(0, 5).join(', ') + (notIndexable.length > 5 ? ', …' : '');
            view.webview.postMessage({
                type: 'streamToken',
                token:
                    `\n⚠️ [Graphify LTM]: ${notIndexable.length} patrón(es) con globs NO aplican al índice del ` +
                    `backend (matchea por segmento de ruta): ${shown}. Los pedidos con rutas sí respetan ` +
                    `la lista completa de File Exclusions.\n`
            });
        }

        // Persistencia por proyecto (best-effort): futuros remaps de cualquier
        // cliente honran el mismo set indexable. Sin patrones no se persiste
        // (no borra configuración guardada por otras vías).
        if (projectName && indexable.length > 0) {
            void fetchWithTimeout(
                `${connectorUrl}/project/map/exclude`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Client-Id': getClientId() },
                    body: JSON.stringify({ project: projectName, exclude: indexable })
                },
                10000
            ).catch(() => null);
        }

        const res = await fetchWithTimeout(
            `${connectorUrl}/project/map`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Client-Id': getClientId() },
                body: JSON.stringify({ path: targetPath, exclude: indexable })
            },
            120000
        ).catch(() => null);

        if (res && res.ok) {
            const data: GiskardResponse<string> | null = await res.json().catch(() => null);
            const msg =
                data && data.success
                    ? data.data || '✓ Grafo de conocimiento indexado.'
                    : `Error: ${data?.error || 'Falló el indexado'}`;
            view.webview.postMessage({ type: 'streamToken', token: `\n✅ [Graphify LTM Memory]: ${msg}\n` });
        } else {
            // Honestidad de mensajes: un fallo (backend caído, timeout) no se
            // anuncia como si se hubiera indexado (era falso positivo pre-wave 021).
            const reason =
                '\n⚠️ [Graphify LTM Memory]: No se pudo indexar el grafo (backend no disponible o tiempo agotado).\n';
            view.webview.postMessage({ type: 'streamToken', token: reason });
        }
        view.webview.postMessage({ type: 'streamComplete' });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'streamError', error: `Graphify error: ${errMsg(err)}` });
    }
}
