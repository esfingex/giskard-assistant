/**
 * Giskard Assistant VSCode Extension — Stream types
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Contratos compartidos por los backends de streaming (remoto, Ollama y
 * backend local). Sin lógica: solo tipos.
 */

import type * as vscode from 'vscode';
import type { ChatMessage } from '../../core/contextWindow';

export interface ModelRuntimeOverrides {
    temperature?: number;
    topP?: number;
    numCtx?: number;
    numPredict?: number;
    think?: boolean;
    thinkBudget?: number;
}

/** Shared streaming context passed by the caller */
export interface StreamContext {
    /** Wave 086: id del chat para el harness (header X-Chat-Id). */
    chatId?: string;
    view: vscode.WebviewView;
    abortController: AbortController;
    /** Accumulated full response text (updated in-place for legacy methods) */
    lastBotResponse: { text: string };
    overrides?: ModelRuntimeOverrides;
}

/** Contexto extendido para el streaming remoto (callback de diff + estado del host) */
export interface RemoteStreamContext {
    /** Wave 086: id del chat (header X-Chat-Id para el harness). */
    chatId?: string;
    view: vscode.WebviewView;
    abortController: AbortController;
    lastBotResponse: { text: string };
    maybeAutoTriggerDiff(
        userPrompt: string,
        reply: string,
        extractedPath?: string,
        includeActiveFile?: boolean
    ): Promise<void>;
    clearAbort(): void;
    /** Tag de la conexión (anthropic, gemini, openai, openrouter…) para elegir el contrato. */
    connectionTag?: string;
    /** true = re-prompt automático del bucle de tools: el historial guarda un marcador compacto, no el contexto acumulado. */
    autoFollowUp?: boolean;
    /** Wave 036: diagnósticos locales opt-in (setting giskard-assistant.diagnostics). */
    diagnosticsEnabled?: boolean;
    /** Wave 038: clave de historial (pestaña::modelo::proveedor con aislamiento opt-in). */
    historyKey?: string;
    /**
     * Wave 053: watchdog de inactividad tras el primer token. Default:
     * 120 s (300 s para modelos grandes). Expuesto para tests y overrides.
     */
    idleTimeoutMs?: number;
    /** Hiperparámetros guardados en Settings → Modelo. */
    overrides?: ModelRuntimeOverrides;
    /** Historial del tab (para memoria conversacional del chat remoto) */
    getTabHistory?(tabId?: string): ChatMessage[];
    saveTabHistory?(tabId: string | undefined, user: string, assistant: string): void;
    /** Wave 014: el modelo existe en el catálogo pero la cuenta no tiene acceso — el host lo quita del picker */
    onModelUnavailable?(model: string, reason: string): void;
}
