/**
 * Giskard Assistant VSCode Extension — Core: tool calls nativas (function calling)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 134: el chat NO envía `tools` al proveedor — enseña la gramática de
 * tool calls por texto (promptBuilder). Aun así, varios servidores (NIM,
 * gateways OpenAI-compat) parsean los tokens nativos de tool call del modelo
 * y los devuelven por el canal estructurado `delta.tool_calls`, con el
 * `content` vacío o reducido a la narración previa ("Let me list the root
 * directory."). Visto en vivo el 2026-12-18: turnos que cerraban con
 * finish=stop sin ejecutar nada, con reply=" " o sólo la narración. Ese canal
 * se descartaba en silencio.
 *
 * Esta célula ensambla los fragmentos por index y los re-emite en la
 * gramática de texto del chat ([TOOL_CALL] … [/END_TOOL]) para que el
 * pipeline existente (pills, aprobación, ejecución, follow-up) las corra.
 * Sin vscode ni red: testeable con node:test.
 */

export interface NativeToolCallFragment {
    index: number;
    id?: string;
    name?: string;
    /** Fragmento de los argumentos: string JSON en pedazos. */
    args?: string;
}

export interface NativeToolCall {
    id?: string;
    name: string;
    args: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

/** Fragmentos de `delta.tool_calls` / `message.tool_calls` (shape OpenAI). */
export function nativeToolCallFragments(raw: unknown): NativeToolCallFragment[] {
    if (!Array.isArray(raw)) return [];
    const out: NativeToolCallFragment[] = [];
    raw.forEach((item, position) => {
        const call = asRecord(item);
        const fn = asRecord(call.function);
        const name =
            typeof fn.name === 'string' ? fn.name : typeof call.name === 'string' ? call.name : undefined;
        const rawArgs = fn.arguments ?? call.arguments ?? call.args ?? call.parameters;
        // Algunos gateways mandan los argumentos ya como objeto (no como string JSON).
        const args =
            typeof rawArgs === 'string'
                ? rawArgs
                : rawArgs && typeof rawArgs === 'object'
                  ? JSON.stringify(rawArgs)
                  : undefined;
        if (name === undefined && args === undefined) return;
        out.push({
            index: typeof call.index === 'number' ? call.index : position,
            id: typeof call.id === 'string' ? call.id : undefined,
            name,
            args
        });
    });
    return out;
}

/** Acumulador con estado, uno por stream. */
export function createNativeToolCallAccumulator() {
    const slots = new Map<number, { id?: string; name: string; args: string }>();
    return {
        push(fragments: NativeToolCallFragment[]): void {
            for (const fragment of fragments) {
                const slot = slots.get(fragment.index) ?? { name: '', args: '' };
                if (fragment.id) slot.id = fragment.id;
                // El nombre suele venir una sola vez; si el proveedor lo repite por
                // chunk, no se duplica.
                if (fragment.name && !slot.name.endsWith(fragment.name)) slot.name += fragment.name;
                if (fragment.args) slot.args += fragment.args;
                slots.set(fragment.index, slot);
            }
        },
        get count(): number {
            return slots.size;
        },
        /**
         * Llamadas completas: nombre y argumentos con JSON de objeto válido.
         * Una llamada con argumentos inválidos se descarta: no se adivina un
         * tool call (podría ser una escritura o un exec).
         */
        calls(): NativeToolCall[] {
            const out: NativeToolCall[] = [];
            for (const slot of slots.values()) {
                const name = slot.name.trim();
                if (!name) continue;
                let parsed: unknown = {};
                if (slot.args.trim()) {
                    try {
                        parsed = JSON.parse(slot.args);
                    } catch {
                        continue;
                    }
                }
                out.push({ id: slot.id, name, args: asRecord(parsed) });
            }
            return out;
        }
    };
}

/** Re-emite las llamadas en la gramática de texto que el chat ya sabe ejecutar. */
export function synthesizeToolCallText(calls: NativeToolCall[]): string {
    return calls
        .map((call) => `[TOOL_CALL] ${JSON.stringify({ tool: call.name, args: call.args })} [/END_TOOL]`)
        .join('\n');
}
