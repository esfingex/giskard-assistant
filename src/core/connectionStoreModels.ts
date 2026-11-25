/**
 * Giskard Assistant VSCode Extension — Core: Overrides por modelo
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de connectionStore.ts. Persistencia de hiperparámetros
 * por modelo en globalState; la clase delega para mantener la API.
 */

import type * as vscode from 'vscode';
import { MODEL_OVERRIDES_KEY } from './constants';
import { DEFAULT_MODEL_SETTINGS, type ModelSettings } from './modelCapabilities';

export function getModelOverrides(context: vscode.ExtensionContext, modelName: string): ModelSettings {
    const allMap = context.globalState.get<Record<string, ModelSettings>>(MODEL_OVERRIDES_KEY, {});
    return allMap[modelName] || { ...DEFAULT_MODEL_SETTINGS };
}

export async function saveModelOverrides(
    context: vscode.ExtensionContext,
    modelName: string,
    settings: Partial<ModelSettings>
): Promise<void> {
    const allMap = context.globalState.get<Record<string, ModelSettings>>(MODEL_OVERRIDES_KEY, {});
    const current = allMap[modelName] || { ...DEFAULT_MODEL_SETTINGS };
    allMap[modelName] = { ...current, ...settings };
    await context.globalState.update(MODEL_OVERRIDES_KEY, allMap);
}

/** Delete stored hyperparameter overrides for a specific model name */
export async function removeModelOverrides(
    context: vscode.ExtensionContext,
    modelName: string
): Promise<void> {
    const allMap = context.globalState.get<Record<string, ModelSettings>>(MODEL_OVERRIDES_KEY, {});
    if (allMap[modelName]) {
        delete allMap[modelName];
        await context.globalState.update(MODEL_OVERRIDES_KEY, allMap);
    }
}
