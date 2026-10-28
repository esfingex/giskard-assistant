/**
 * Giskard Assistant VSCode Extension — Adapter: Stream Manager (fachada)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Punto de entrada estable del streaming. La implementación vive en
 * ./stream/ — un módulo por backend (remote, ollama, giskard-sys) más los
 * helpers HTTP y el emisor de razonamiento.
 */

export type {
    ModelRuntimeOverrides,
    StreamContext,
    RemoteStreamContext
} from './stream/types';
export { createThinkingEmitter } from './stream/thinking';
export {
    streamFromGiskardSys,
    clearOllamaCache,
    resolveGiskardSysOllama
} from './stream/giskardSys';
export { streamFromOllamaLegacy, streamOllamaChat } from './stream/ollama';
export { streamFromRemoteApi } from './stream/remote';
