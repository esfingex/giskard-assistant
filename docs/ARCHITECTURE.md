# Architecture — Giskard Assistant (VSCode Extension)

> Mapa interno del sistema. Actualizado en la wave 030; el detalle histórico
> vive en `.planning/STATE.md` y las decisiones en memoria nativa
> (`GET /memory/graph?filter=project:giskard-assistant` de giskard-sys).

## Qué es

Extensión de VS Code con: chat multi-pestaña multi-proveedor (Ollama local,
NVIDIA NIM, OpenAI, DeepSeek, Kimi, Qwen, Gemini, Anthropic, OpenRouter,
giskard-sys), bucle agéntico host-side con tools read-only, Agent Manager
(run agénticos remotos en paralelo), Ediciones in-place con diff, contexto de
archivo activo, File Exclusions, y conector opcional al backend
[giskard-sys](../..) (sandbox `/exec`, memoria nativa, mapa de proyecto).

Geografía: **core puro** (testeable con node), **adapters de células**
(patrones: funciones puras de `this` con bolsa de contexto explícito) y
**media/** (webview ES5 con scope global compartido).

## Contrato postMessage (fuente única)

`src/core/webviewContract.ts` define las unions `HostToWebviewMessage` y
`WebviewToHostMessage`. Cualquier `type:` nuevo fuera del contrato rompe el
drift guard (`tests/webviewContract.test.js`). Lista de listeners muertos
documentada en el propio test (allowlist).

Flujo de un turno:

```text
Webview (media/chatView.js send)
  → WebviewToHost { sendMessage }
  → src/adapters/messageRouter.ts → promptHandlers.resolvePromptTarget()
  → core/chatTransport.ts (endpoint/headers/body/parse por contrato)
     ├─ local (loop host): cells/agentLoop.ts → core/agentLoopCore.ts
     │                      → executeReadOnlyTool (adapters/toolHandlers.ts)
     ├─ remoto: chatWebview.streamRemote → chatTransport
     └─ giskard-sys: streamManager.ts (/llm/stream)
  → HostToWebview { streamStatus | streamToken | streamComplete | streamError }
  → media/chatRouter.js → chatStreamHandlers.js / chatToolResults.js
```

## Capa de proveedores

- `core/chatTransport.ts`: resuelve endpoint/headers/body + parseo SSE por
  protocolo (`openai`, `anthropic`, `gemini-openai`). Sin dependencias de
  `vscode` (testeado con node).
- `core/providers/*`: catálogo por proveedor (tags, ventanas, listado de
  modelos); `providerCatalog.ts` + `providers/index.ts` los registran.
- Presets: `adapters/freePreset.ts` (:free de OpenRouter, no toca el activo).

## Presupuesto de tokens (tres capas separadas por diseño)

| Capa | Archivo | Qué decide |
| :-- | :-- | :-- |
| Estimador/recortes | `core/contextWindow.ts` | `estimateTokens`, `trimHistory`, `buildChatMessages`, ventana por modelo (`set/getModelMaxContextWindow`) |
| Presupuesto del bucle | `core/agentBudget.ts` | `calculateLoopBudget(model, overrides, defaultNumPredict)` — UNA fórmula para chat (default 8192) y Agent Manager (4096), cap numCtx 32768 |
| Fusible de rondas | `core/toolBudget.ts` | `clampToolRounds` (`maxToolRounds`, default 24) + `resolveToolContextTokens` (35% remoto / 75% stateless, override `maxToolContextTokens`) |
| Bucle puro | `core/agentLoopCore.ts` | modelo → tools read-only → modelo con sinks; el chat y Agent Manager son adaptadores |

## Tools del agente

- Parser: `core/toolCalls.ts` (`extractToolCalls`, `HostToolCall`,
  `READ_ONLY_ACTIONS`); el webview tiene su espejo en `media/chatTools.js`
  (`normalizeToolCall` + dedupe, wave 024).
- Ejecución read-only host-side: `adapters/toolHandlers.ts`
  (`executeReadOnlyTool`); escritura/exec pasan por tarjetas de
  aprobación (`media/chatTools.js showToolApprovalCard`, timeout 60 s y
  feedback al modelo en rechazo, wave 028).
- `exec` del backend: `POST /exec` con whitelist + path jail; respuestas
  tolerantes vía `core/httpJson.ts` (status + preview del cuerpo).
- Exclusiones: `core/exclusions.ts` (matcher gitignore-like) aplicadas en
  read/list/search/glob y en las reglas de proyecto; el índice
  `/project/map` del backend honra solo segmentos literales — los globs
  se omiten del envío y se avisan (BCF id 16).

## Webview

- Shell + estilos: `adapters/htmlShell.ts` (dos capas de tokens: variables
  nativas de VS Code base + presets de la 🎨 Theme Palette vía
  `selectTheme`/`setPaletteValues`).
- Módulos (orden en `htmlShell.ts`): chatUtils → chatTools → chatMarkdown →
  chatState → chatTabs → chatMessages → connectionsView → mcpView →
  chatStreamHandlers → chatToolResults → chatRouter → chatView.
- Estado global compartido (streaming, taps, presupuesto de tools) vivía en
  `chatState.js`; el router delega por `type`.

## Verificación y release

- `npm run verify` = `tsc` + `eslint` (0 errores) + size gate (≤500 líneas) +
  `node --test tests/*.test.js` (tests puros sobre `out/` compilado).
- Remap del mapa estructural (giskard-sys `/project/map`) tras cada commit
  que toca fuente; ADRs a memoria nativa por wave.
- Empaquetado: `npm run package` (vsce, sin dependencias — media vendida).
- CI: `.github/workflows/ci.yml` corre `npm run verify` en push/PR.

## Configuración relevante

`giskard-assistant.maxToolRounds` (fusible rondas), `maxToolContextTokens`
(override absoluto), `toolPermissions` (`ask`/`auto`), `workspaceSandbox`,
`clientToken` (para giskard-sys en modo estricto), `connectorUrl`.

## Deudas conocidas (vivas, con evidencia)

- E2E GUI de streaming/aplicación/pensamiento (backlog desde 024; hoy:
  unit + smokes manuales en `.planning/continue-here.md`).
- Migración de strings a `vscode.nls` (hoy: `core/i18n.ts` con loc files,
  no NLS nativo).
- Validación de URL de conexión en add/test (SecretStorage ya guarda claves).
- `connectionStore.ts`/`webviewContract.ts`/`mcpHandlers.ts`/`chatWebview.ts`
  >500 líneas (warning del size gate, no bloqueante).
