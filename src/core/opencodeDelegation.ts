/**
 * Giskard Assistant VSCode Extension — Core: Delegación a OpenCode local
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 056: los modelos free-tier de OpenCode solo se pueden usar DENTRO de
 * OpenCode (403 para clientes externos). Este módulo crea una sesión local
 * con el agente `explore` (solo lectura), manda un prompt, espera el
 * resultado y borra la sesión.
 *
 * Sin vscode: descubre el servicio local (state/service.json), habla HTTP con
 * Basic auth y devuelve un resultado plano. El adapter decide cuándo usarlo.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { errMsg, isAbortErr } from './errMsg';

export interface OpenCodeService {
    /** http://127.0.0.1:<port> (solo loopback). */
    url: string;
    /** Password de ~/.local/state/opencode/service.json (nunca se loguea). */
    password: string;
}

export interface DelegationOptions {
    prompt: string;
    /** Directorio del workspace/proyecto donde corre el subagente. */
    directory: string;
    /** id (beam-free) o provider/id (opencode-go/beam-free); vacío = default. */
    model?: string;
    timeoutMs?: number;
    /**
     * Wave 117: continuar una sesión existente en vez de crear una nueva —
     * multi-turno: el resultado anterior incluye sessionID y el modelo puede
     * pasarlo de vuelta para seguir el hilo con el subagente.
     */
    sessionID?: string;
}

export interface DelegationResult {
    ok: boolean;
    text?: string;
    error?: string;
    sessionID?: string;
    model?: string;
    cost?: number;
}

export interface DelegationDeps {
    /** null = simular servicio ausente (tests); undefined = descubrir. */
    service?: OpenCodeService | null;
    /** Inyectable para tests; default = fetch global. */
    fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const MIN_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 900_000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/** Valida y normaliza el JSON de service.json. Solo acepta loopback. */
export function parseServiceFile(raw: unknown): OpenCodeService | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    const password = typeof obj.password === 'string' ? obj.password.trim() : '';
    if (!url || !password) return null;

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (!/^https?:$/.test(parsed.protocol)) return null;
    if (!LOOPBACK_HOSTS.has(parsed.hostname)) return null;
    return { url: parsed.origin, password };
}

/** Lee ~/.local/state/opencode/service.json; null si OpenCode no está activo. */
export async function discoverOpenCodeService(): Promise<OpenCodeService | null> {
    const candidates = [
        path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'),
        path.join(os.homedir(), '.config', 'opencode', 'service.json')
    ];
    for (const file of candidates) {
        try {
            const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'));
            const service = parseServiceFile(raw);
            if (service) return service;
        } catch {
            /* siguiente candidato */
        }
    }
    return null;
}

function authHeader(service: OpenCodeService): string {
    return `Basic ${Buffer.from(`opencode:${service.password}`, 'utf8').toString('base64')}`;
}

function apiUrl(service: OpenCodeService, endpoint: string): string {
    return `${service.url}${endpoint}`;
}

async function requestJson<T>(
    fetchImpl: typeof fetch,
    url: string,
    init: RequestInit,
    timeoutMs: number
): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { ...init, signal: controller.signal });
        const raw = await res.text();
        let data: unknown = null;
        if (raw) {
            try {
                data = JSON.parse(raw);
            } catch {
                data = raw;
            }
        }
        if (!res.ok) {
            const detail =
                data && typeof data === 'object'
                    ? String(
                          (data as { message?: unknown; error?: unknown }).message ||
                              (data as { error?: unknown }).error ||
                              JSON.stringify(data)
                      )
                    : String(data || res.statusText || res.status);
            throw new Error(`OpenCode HTTP ${res.status}: ${detail}`);
        }
        return data as T;
    } finally {
        clearTimeout(timer);
    }
}

interface OpenCodeModelInfo {
    id?: string;
    modelID?: string;
    providerID?: string;
    type?: string;
    enabled?: boolean;
    status?: string;
    name?: string;
}

function labelOf(model: OpenCodeModelInfo): string {
    const id = model.modelID || model.id || '?';
    return model.providerID ? `${model.providerID}/${id}` : id;
}

function matchesModel(model: OpenCodeModelInfo, requested: string): boolean {
    const id = String(model.id || '');
    const modelID = String(model.modelID || '');
    const provider = String(model.providerID || '');
    const full = provider ? `${provider}/${modelID || id}` : modelID || id;
    return requested === id || requested === modelID || requested === full;
}

function modelRefOf(model: OpenCodeModelInfo): { id: string; providerID: string } | null {
    const id = String(model.modelID || model.id || '').trim();
    const providerID = String(model.providerID || '').trim();
    if (!id || !providerID) return null;
    return { id, providerID };
}

interface ResolvedModel {
    /** null = usar el default de OpenCode (evita el quirk de hungerg-free). */
    ref: { id: string; providerID: string } | null;
    label: string;
    requested: string;
}

async function resolveModel(
    service: OpenCodeService,
    requested: string,
    fetchImpl: typeof fetch,
    timeoutMs: number
): Promise<ResolvedModel> {
    const headers = { Authorization: authHeader(service) };
    let models: OpenCodeModelInfo[];
    try {
        const list = await requestJson<{ data?: OpenCodeModelInfo[] }>(
            fetchImpl,
            apiUrl(service, '/api/model'),
            { headers },
            timeoutMs
        );
        models = Array.isArray(list?.data) ? list.data : [];
    } catch {
        models = [];
    }

    let defaultModel: OpenCodeModelInfo | null = null;
    try {
        const def = await requestJson<{ data?: OpenCodeModelInfo }>(
            fetchImpl,
            apiUrl(service, '/api/model/default'),
            { headers },
            Math.min(timeoutMs, 10_000)
        );
        defaultModel = def?.data || null;
    } catch {
        defaultModel = null;
    }

    const usable = models.filter(
        (m) => m && m.type === 'chat' && m.enabled !== false && m.status !== 'deprecated'
    );
    const wanted = (requested || '').trim();

    if (!wanted) {
        if (defaultModel) {
            return { ref: null, label: labelOf(defaultModel), requested: '' };
        }
        const first = usable[0];
        const ref = first ? modelRefOf(first) : null;
        if (!first || !ref) throw new Error('OpenCode no reportó modelos de chat usables.');
        return { ref, label: labelOf(first), requested: '' };
    }

    const matches = usable.filter((m) => matchesModel(m, wanted));
    if (matches.length === 0) {
        const examples = usable.slice(0, 6).map(labelOf).join(', ');
        throw new Error(
            `Modelo '${wanted}' no encontrado en OpenCode.` + (examples ? ` Ejemplos: ${examples}` : '')
        );
    }
    // Si el mismo id existe en opencode y opencode-go, preferir el provider
    // del modelo default (normalmente Go, que es el que tiene suscripción).
    let match = matches[0];
    if (matches.length > 1 && defaultModel?.providerID) {
        match = matches.find((m) => m.providerID === defaultModel.providerID) || match;
    }
    const isDefault = defaultModel ? matchesModel(defaultModel, wanted) : false;
    const ref = isDefault ? null : modelRefOf(match);
    if (!isDefault && !ref) {
        throw new Error(`El modelo '${wanted}' no tiene providerID resoluble.`);
    }
    return { ref, label: labelOf(match), requested: wanted };
}

/**
 * Permisos de la sesión: solo lectura real. `*: deny` primero y allow
 * explícito después; los denies sensibles van al final (última regla gana).
 */
const READ_ONLY_PERMISSIONS = [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'grep', resource: '*', effect: 'allow' },
    { action: 'glob', resource: '*', effect: 'allow' },
    { action: 'webfetch', resource: '*', effect: 'allow' },
    { action: 'websearch', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'deny' },
    { action: 'read', resource: '*.env.*', effect: 'deny' },
    { action: 'read', resource: '*.pem', effect: 'deny' },
    { action: 'read', resource: '*.key', effect: 'deny' },
    { action: 'read', resource: '*id_rsa*', effect: 'deny' },
    { action: 'read', resource: '*id_ed25519*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'write', resource: '*', effect: 'deny' },
    { action: 'external_directory', resource: '*', effect: 'deny' },
    { action: 'subagent', resource: '*', effect: 'deny' },
    { action: 'question', resource: '*', effect: 'deny' }
];

const DELEGATION_PREAMBLE = [
    'Eres un subagente de SOLO LECTURA delegado por Giskard Assistant.',
    'No modifiques archivos, no ejecutes shell y no pidas permisos.',
    'Respondé en español, con hallazgos concretos (rutas y líneas cuando aplique).',
    'Si la tarea pide escribir o ejecutar algo, explicá que no podés y devolvé el análisis.',
    '',
    'TAREA:'
].join('\n');

type OcMessage = { type?: string; content?: unknown; cost?: unknown; name?: unknown };
type OcPart = { type?: string; text?: unknown };

function assistantText(messages: unknown[]): string {
    const list = messages as OcMessage[];
    const assistants = list.filter((m) => m && m.type === 'assistant');
    const last = assistants[assistants.length - 1];
    if (!last || !Array.isArray(last.content)) return '';
    return (last.content as OcPart[])
        .filter((c) => c && c.type === 'text')
        .map((c) => String(c.text || ''))
        .join('\n')
        .trim();
}

/**
 * Delega una tarea de solo lectura a OpenCode local y devuelve el texto final.
 * Nunca lanza: el caller recibe `{ok:false,error}`.
 */
export async function delegateToOpenCode(
    options: DelegationOptions,
    deps: DelegationDeps = {}
): Promise<DelegationResult> {
    const prompt = String(options.prompt || '').trim();
    if (!prompt) return { ok: false, error: 'La delegación requiere un prompt.' };
    if (!path.isAbsolute(options.directory)) {
        return { ok: false, error: 'El directorio de la delegación debe ser absoluto.' };
    }

    const service = deps.service === undefined ? await discoverOpenCodeService() : deps.service;
    if (!service) {
        return {
            ok: false,
            error:
                'OpenCode local no está corriendo (no se encontró service.json). ' +
                'Ejecutá `opencode service status` o abrí OpenCode y reintentá.'
        };
    }

    const fetchImpl = deps.fetchImpl || fetch;
    const timeoutMs = Math.max(
        MIN_TIMEOUT_MS,
        Math.min(MAX_TIMEOUT_MS, options.timeoutMs || DEFAULT_TIMEOUT_MS)
    );
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: authHeader(service)
    };

    let sessionID: string | undefined;
    try {
        // Wave 117: si viene sessionID, la sesión ya existe — se continúa con
        // el MISMO modelo/contexto del subagente (multi-turno). Crear solo si
        // falta.
        if (options.sessionID) {
            sessionID = String(options.sessionID);
        }
        let modelRef: { id: string; providerID: string } | null | undefined;
        let modelLabel: string | undefined;
        if (!sessionID) {
            const model = await resolveModel(service, options.model || '', fetchImpl, timeoutMs);
            modelRef = model.ref;
            modelLabel = model.label;
        }

        if (!sessionID) {
            const body: Record<string, unknown> = {
                agent: 'explore',
                title: `Giskard delegation: ${prompt.replace(/\s+/g, ' ').slice(0, 70)}`,
                location: { directory: options.directory },
                permissions: READ_ONLY_PERMISSIONS
            };
            if (modelRef) body.model = modelRef;

            const created = await requestJson<{ data?: { id?: string } }>(
                fetchImpl,
                apiUrl(service, '/api/session'),
                { method: 'POST', headers, body: JSON.stringify(body) },
                timeoutMs
            );
            sessionID = created?.data?.id;
            if (!sessionID) throw new Error('OpenCode no devolvió el id de la sesión.');
        }

        const text = `${DELEGATION_PREAMBLE}\n${prompt}`;
        await requestJson(
            fetchImpl,
            apiUrl(service, `/api/session/${encodeURIComponent(sessionID)}/prompt`),
            { method: 'POST', headers, body: JSON.stringify({ text }) },
            timeoutMs
        );

        await requestJson(
            fetchImpl,
            apiUrl(service, `/api/experimental/session/${encodeURIComponent(sessionID)}/wait`),
            { method: 'POST', headers },
            timeoutMs
        );

        const messages = await requestJson<{ data?: unknown[] }>(
            fetchImpl,
            apiUrl(service, `/api/session/${encodeURIComponent(sessionID)}/message?limit=100`),
            { headers },
            timeoutMs
        );
        const list = Array.isArray(messages?.data) ? messages.data : [];
        const textOut = assistantText(list);
        if (!textOut) throw new Error('OpenCode no devolvió texto final (¿sesión vacía?).');

        const last = ([...(list as OcMessage[])] as OcMessage[])
            .reverse()
            .find((m) => m && m.type === 'assistant');
        return {
            ok: true,
            text: textOut,
            sessionID,
            model: modelLabel,
            cost: typeof last?.cost === 'number' ? last.cost : undefined
        };
    } catch (err: unknown) {
        const aborted = isAbortErr(err) || /abort/i.test(String(errMsg(err) || ''));
        if (sessionID) {
            await requestJson(
                fetchImpl,
                apiUrl(service, `/api/session/${encodeURIComponent(sessionID)}/interrupt`),
                { method: 'POST', headers },
                5_000
            ).catch(() => undefined);
        }
        return {
            ok: false,
            error: aborted
                ? `Timeout de delegación (${Math.round(timeoutMs / 1000)}s). La sesión se interrumpió y borró.`
                : String(errMsg(err)),
            sessionID
        };
    } finally {
        if (sessionID) {
            await requestJson(
                fetchImpl,
                apiUrl(service, `/api/session/${encodeURIComponent(sessionID)}`),
                { method: 'DELETE', headers },
                5_000
            ).catch(() => undefined);
        }
    }
}
