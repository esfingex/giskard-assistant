# CHANGELOG — Giskard Assistant (VSCode Extension)

## [Unreleased]

### Agente y herramientas (waves 109-134)

- **Tool calls nativas y mal formadas (134):** las tool calls que un proveedor devuelve por el canal nativo `delta.tool_calls` se re-emiten en la gramática de texto del chat y se ejecutan por el pipeline de siempre (antes se descartaban y el turno terminaba sin hacer nada). Una respuesta que es un tool call ininteligible (sopa de tags) ya no se muestra como respuesta final: se re-pide una vez con el formato exacto y, si vuelve a fallar, el chat lo avisa. La línea `stream end` del canal de auditoría suma `think=`, `native=` y `malformed=`.
- **Skills del workspace (109, 119):** índice de skills inyectado en el system prompt e indexado recursivo de `SKILL.md` (profundidad 5) con caché por TTL.
- **Gramáticas nativas de tool calls (110, 129, 130, 132/133):** scanner DSML (DeepSeek) y GLM nativo, parser tolerante a JSON con newlines literales, reparación de `write_file` con comillas sin escapar, y JSON forzado por gramática + few-shot en el loop Ollama.
- **Web nativa (112, 113b):** tools `web_search` (SearXNG local) y `web_fetch` con guard SSRF, ruteadas también desde el webview y tratadas como read-only.
- **Compactación y permisos (116, 118):** compactación mecánica del historial y política declarativa de permisos.
- **Delegación y ejecución (114, 117, 128):** feedback de `exec` con pistas accionables, delegaciones multi-turno con registro visible y auto-ruteo de Python al venv del proyecto.
- **Salud de proveedores y fallback (122, 126):** cadena de fallback de modelos ante fallo del proveedor y salud NIM real en el picker (`listed != alive`).
- **Editor y UX (121, 123-125):** generador de mensajes de commit desde staged, notificación de tarea larga + contador de tokens, tool `get_diagnostics` sobre el panel Problemas.
- **Modelos de razonamiento (131):** modo reasoner con presupuestos de salida ×4 y pasos ×2.
- **Avisos (105-107):** OpenCode Go vs pay-as-you-go, eliminación del modal de horario peak de DeepSeek y traza de seguimiento diferido.
- **Sandbox y calidad (108, 111, 109a/109b):** jaula bubblewrap para `exec`/`check`, limpieza de warnings `no-explicit-any`, comandos declarados y registrados sin divergencias, y no perder el content del último chunk con `finish_reason`.

### Integración continua

- **CI + VSIX:** el workflow de GitHub Actions corre `verify` + `e2e:core`, empaqueta el `.vsix` con `npm run package` y lo publica como artefacto en cada push. En `main` crea o actualiza automáticamente el GitHub Release `v<version de package.json>` con el `.vsix` adjunto (y un tag `v*` publicado apunta a su propio Release).
- **Tests:** gate verde con **479/479 tests**.

## [0.9.0] - 2026-11-11

> **Renumeración honesta.** Se retira la línea pública `4.x`: el número no
> describía madurez medida. `0.9.0` es **beta / pre-1.0** y así se declara
> (`preview: true` en `package.json`). No se elimina funcionalidad: el
> historial `4.x` queda abajo como registro de la etapa anterior. Los
> criterios medibles para llegar a 1.0 viven en la ADR de versionado de la
> memoria del proyecto.

### Seguridad (waves 045-048)

- **Rutas sensibles intocables (045):** `core/security.ts` puro (`isSensitivePath`, `isPathInside` con `path.relative`) bloquea `.env`, claves, `.ssh`/`.aws`/`.kube` y service accounts en read/write/edit/list/search/glob; `.env.example` sigue permitido. `openDiff` exige Workspace Trust y ya no aplica diffs con rutas inválidas.
- **API keys fail-closed (046):** `resolveApiKeyForTag` deja de caer en la clave de otra conexión; el inline completion remoto pasa a opt-in (`inlineCompletionAllowRemote=false`).
- **Webview sin red (047):** CSP `connect-src 'none'`, `escapeHtml` escapa comillas, `toolPermissions` se fuerza a `ask` en workspaces no confiables y el webview de ajustes usa nonce.
- **Symlinks cerrados (048):** `search`/`glob` resuelven el **realpath**; un enlace dentro del workspace que apunte a `.env`, llaves o fuera del root queda bloqueado. Tests de política de secretos y drift guards de CSP/scopes/untrusted.

### Fiabilidad del chat y del bucle agéntico (waves 028, 032-035, 042-043)

- **Gates observables y feedback real (028):** rechazo y timeout de una tarjeta se re-inyectan al modelo (ya no cree que su escritura ocurrió); `core/httpJson.ts` valida `ok`/content-type y reporta status + preview — se acabó el `Unexpected non-whitespace character after JSON`.
- **Salida escalada por ventana (032):** `streamOutputBudget` pide 16k/8k/4k según la ventana del modelo (cap 50%) en vez de 4096 fijos, y el corte por tope se anuncia (`finish_reason` / `stop_reason`) en los cuatro caminos de stream.
- **`edit_file` de verdad (033):** reemplazo `old_text`/`new_text` byte-exacto, 0/N ocurrencias = error con recuento, tarjeta con antes/después y rechazo que devuelve feedback al modelo.
- **Verificación sin fantasmas (034):** `autoVerifyAndFix` ejecuta la suite en el `cwd` del workspace; el `npm error Missing script: test` ya no amputa el ciclo del agente.
- **Disciplina de salida (035):** cabecera de sistema con conducta explícita — no re-analizar lo ya discutido, tope ~400 líneas, no imprimir archivos completos, prohibido inventar métricas.
- **Follow-up resiliente (042):** si el proveedor tira la conexión tras aprobar una tool, el resultado se re-encola, se avisa y se reintenta una vez, con guard anti-loop por label.
- **Aprobación sin límite (043):** `toolApprovalTimeout` por defecto `0` (espera indefinida); con N>0 el auto-descarte es visible y el pendiente se re-encola.

### Render y UX del chat (waves 031, 038-040)

- **Reportes largos legibles (031):** el preprocesado de markdown ya no parte negritas ni tablas a mitad de frase (adiós `**` literales).
- **Historial aislable (038):** historial por (modelo, proveedor), opt-in; cambiar de IA ofrece cambiar aquí / pestaña nueva / cancelar.
- **Aplicar honesto y navegación (039):** "Aplicar bloque" solo cuando el bloque declara la ruta (no por prosa cercana), jump-to-bottom flotante estilo opencode.
- **Instrucciones personalizadas (040):** `.giskard/instructions.md` versionable + comando que crea/abre la plantilla.

### Diagnóstico y proveedores (waves 036-037, 044)

- **Diagnósticos locales opt-in (036):** anillo de 200 eventos con TTFB, throughput y `finish_reason`; comando "Giskard: Diagnósticos del chat". Nada sale del equipo.
- **Cascade de modelos en paralelo (037):** los fetchers remotos corren con `Promise.allSettled` y gana el **primer listado no vacío según el orden de prioridad**, no el primero que responde.
- **Auditoría persistente (044):** canal "Giskard Assistant" con tarjetas mostradas/aprobadas/descartadas y cambios de modelo, sin contenido de prompts.

### Calidad interna (waves 029-030)

- **Presupuesto del bucle unificado (029):** `core/agentBudget.ts` calcula una sola vez (chat 8192, Agent Manager 4096, cap 32768); cero fórmula duplicada.
- **Arquitectura y CI (030):** `docs/ARCHITECTURE.md` y workflow con `npm run verify` en push/PR; el reporte de un agente se auditó claim por claim (4 falsas descartadas antes de tocar código).

## [4.8.0] - 2026-11-03

### Added
- **Agent Manager con bucle agéntico read-only (wave 025):** los runs remotos del Agent Manager ya no disparan un prompt ciego: usan el mismo núcleo del bucle host-side (`core/agentLoopCore.ts`, puro de vscode con sinks) con herramientas de lectura del workspace (`read_file`/`list_dir`/`search`/`glob`). El OutputChannel narra pasos, llamadas a tools y resultados; la tarea puede leer el proyecto real antes de responder. `maxToolRounds` acota las rondas y el presupuesto real es la ventana del modelo.
- **Exclusiones de VS Code honradas aunque traigan `when` (wave 026):** `files.exclude`/`search.exclude` con valores objeto se aplanan por su clave — lo que el editor oculta ya no se filtra al agente ni al índice (el `when` dinámico no se evalúa; dirección fail-safe).

### Fixed
- **Botones de acción legibles en cualquier tema (wave 027):** `secondaryBackground` ≈ `inactiveSelectionBackground` en varios temas disolvía "Aplicar bloque"/"Copiar" dentro del mensaje; los `giskard-btn-*` dentro de `.msg.bot` anclan su superficie a `--vscode-editor-background`, "Aplicar bloque" pasa a peso primario y la ruta va como chip de badge.
- **`/project/map` sin promesas falsas (wave 026):** los patrones con globs (`*.log`) son inoperables en el índice del backend (matchea por segmento); se separan del envío, no se persisten y el webview avisa "N patrón(es) con globs NO aplican al índice".
- **Router del webview bajo el size gate (wave 026):** `chatRouter.js` 675 → 270 líneas; el ciclo del stream vive en `chatStreamHandlers.js` y los resultados de tools en `chatToolResults.js` (extracción byte-exacta, cero cambio de comportamiento).
- El Guard anti double-dispatch y el drift guard de `streamAborted` quedan realineados a los archivos tras la extracción.

## [4.7.0] - 2026-10-28

### Added
- **Transporte multi-proveedor único (`src/core/chatTransport.ts`):** endpoint, headers, body y parseo SSE por contrato (`openai`, `anthropic`, `gemini-openai`). Anthropic usa `/v1/messages` + `x-api-key` + `anthropic-version`; Gemini usa `/v1beta/openai/chat/completions`; OpenAI oficial usa `max_completion_tokens` y omite `temperature` en modelos de razonamiento. Chat remoto, agentes, inline completion y backend local comparten el mismo parser.
- **OpenAI, Anthropic, Gemini y custom como proveedores de primera clase:** listado de modelos por contrato (`/v1/models`, `models?key=`), tags remotos y nombres de display propios; dejan de caer al fallback OpenAI genérico.
- **Presupuesto de contexto por tokens (`contextWindow.ts`):** `messagesTokenCost`, `sliceTextByTokens` y `fitPromptPreservingQuestion` reservan la salida y conservan cabecera + pregunta. Se aplica a streams remotos, backend local, Ollama y bucle agéntico — los modelos de 4k/8k dejan de morir por prompts gigantes.
- **`streamAborted`:** cancelar la generación ya no es un error; conserva la respuesta parcial, cierra el spinner y persiste el histórico.
- **Reintentos y timeout TTFB:** 429/5xx con `Retry-After` en streams remotos; el timeout cubre hasta el primer token y mantiene el latido de cola de los modelos grandes.
- **Reconciliación del picker e historial:** el modelo activo cae al primero disponible si desaparece del catálogo; el historial restaurado reengancha copiar/rutas/bloques de código; las pestañas en segundo plano coalescen renders cada 50 ms y no pisan el acumulador de la pestaña activa.
- **Markdown seguro y resaltado real:** sanitización de HTML (scripts, `on*`, `javascript:`, `data:` no-imagen) y `hljs.highlightElement` post-render (marked v15 ya no soporta `highlight`).
- **MCP robusto:** stdio con `shell:false` (argv sin inyección), handshake `initialize` con espera real y fallback a 1.5 s, parser SSE con buffer y `stream:true`.

### Fixed
- Endpoints Gemini/Anthropic y listado de modelos por contrato.
- `X-Client-Token` ya no se filtra a proveedores externos: solo se inyecta hacia backend local.
- `getConnectorUrl()` prioriza backend local (`tag` o `:3500`) sobre la primera conexión activa.
- El picker ya no se vacía si el catálogo falla por red; se cae a los modelos habilitados.
- `sendModelsList` deja de duplicar todas las requests de modelos (llamaba dos veces al mismo fetch).
- OpenRouter registra la ventana real (`context_length`) en vez de asumir 128k.
- Inline completion usa `/api/chat` en Ollama, `/llm/stream` en backend local y el transporte compartido en remotos.
- Tests de regresión nuevos: transporte multi-proveedor (16), presupuesto de contexto (8) y contrato de `streamAborted`.

## [4.6.0] - 2026-10-28

### Added
- **Razonamiento separado de la respuesta, en bloque colapsable:** los tokens de `reasoning_content` / `thinking` (NIM, DeepSeek, Qwen, Ollama, backend local) ya no se mezclan con lo que dice el modelo. El host los envuelve en `<think>…</think>` y el webview los pinta en un bloque `<details>` **minimizado por defecto**, con botón **Mostrar/Ocultar**; el estado del toggle y su scroll se conservan mientras llegan tokens.
- **El razonamiento no contamina el resto del flujo:** historial, diff automático, detección de tool-calls y el texto que copia el botón 📋 usan solo la respuesta visible (`stripThinking`).

## [4.5.2] - 2026-10-28

### Fixed
- **Ctrl+C sobre texto seleccionado del chat no copiaba:** en webviews de VSCode el atajo lo captura el workbench (el foco de teclado no entra al iframe) o el contexto de clipboard del webview lo bloquea. Handler propio: con selección activa, Ctrl+C/Cmd+C intercepta y copia por el canal confiable `copyToClipboard` del host — además del botón 📋 por mensaje que ya existía.

## [4.5.1] - 2026-10-28

### Fixed
- **Auto-sanado del picker con NIM 404 «not found for account»:** «Actualizar modelos» lista el catálogo público de NIM (disponibilidad de catálogo), pero invocar el modelo depende del acceso por cuenta — por eso un modelo aparecía "disponible" y fallaba al usarlo. Ahora, al fallar con ese 404, el modelo se quita automáticamente del picker (con mensaje que lo explica y cómo recuperarlo con una key nueva).

## [4.5.0] - 2026-10-28

### Added
- **Botón «📋 Copiar» por mensaje del bot:** cada respuesta terminada gana un botón que copia el texto completo al portapapeles vía el canal confiable `copyToClipboard` del host (la selección manual sobre markdown renderizado en webviews falla a menudo). Regresión cubierta por el contrato existente.

### Fixed
- **NIM 404 «Function not found for account» ahora es accionable:** el id `nvidia/llama-3.1-nemotron-70b-instruct` sigue en el catálogo público, pero la API key de la cuenta no tiene acceso a ese modelo (keys viejas de build.nvidia.com quedan atadas a modelos retirados). El chat muestra instrucciones concretas (regenerar key / modelo alternativo) en vez del 404 crudo.

## [4.4.4] - 2026-10-28

### Fixed
- **Cola de modelos grandes en free tier (Nemotron Ultra 550B) = chat colgado indefinidamente:** el timeout de `streamFromRemoteApi` se cancelaba al conectar HTTP, pero NIM conecta rápido y luego el modelo puede tardar minutos en cola server-side sin emitir nada — sin timer activo ni feedback, el chat quedaba pegado en «Generando respuesta…». Ahora el timer cubre **hasta el primer token** (300s modelos grandes / 90s resto), con latido visible cada 15s («en cola del proveedor… Ns»), y el mensaje de timeout reporta los segundos reales y la causa correcta.

## [4.4.3] - 2026-10-28

### Fixed
- **El badge del chat no cambiaba al cambiar de modelo:** el encabezado mostraba el modo de la conexión global (se clavaba en «🌐 NVIDIA» u «⚡ Ollama Directo») aunque el modelo seleccionado perteneciera a otro proveedor. Nueva `refreshModelProviderBadge()` (webview): deriva el badge del mapa modelo→proveedor del chat (`_modelProviderMap`), mostrando el proveedor del modelo ACTIVO en cada picker/pestaña/restauración; cae al modo de conexión solo cuando el modelo no tiene proveedor conocido.

## [4.4.2] - 2026-10-28

### Fixed
- **Grupos de conexiones desaparecían en silencio con filtro activo:** en `Active LLM Models`, si un filtro de capacidad (🎁 Free, 🧠…) o de búsqueda dejaba a un grupo con 0 coincidencias, el grupo entero se eliminaba del árbol — p. ej. NVIDIA NIM desaparecía con el filtro 🎁 Free porque NIM no tiene ningún modelo `:free` y hacía creer que la conexión se había perdido. Ahora el grupo a 0 se lista colapsado y griseado: «(0 de N coinciden con el filtro)».

## [4.4.1] - 2026-10-28

### Fixed
- **Badge del chat mentía sobre el modo activo:** con una conexión remota activa (NVIDIA NIM, DeepSeek, Kimi, Qwen) el encabezado mostraba «⚡ Ollama Directo». Ahora `sendModelsList` clasifica el modo real (`backend local activo` / `remoteActive` / `ollamaDirect`) y el badge muestra «🌐 <TAG>» del proveedor activo.

## [4.4.0] - 2026-10-28

### Added
- **Filtro de capacidad 🎁 Free Tier** en `Active LLM Models` (botón de filtro 🧠 🛠️ 👁️ 🧩): nueva opción `free` que filtra los modelos marcados con sufijo `:free` (convención de free tier en OpenRouter). Los locales de Ollama no cuentan por decisión de diseño (el filtro sería "todo") — semántica de tier del proveedor, no de precio. Regresión: `tests/modelCapabilities.test.js`.

## [4.3.1] - 2026-10-28

### Fixed
- **Muerte silenciosa del loop agéntico (wave 013):** el modelo respondía, leía archivos y luego no decía nada. Cadena corregida:
  - Doble ejecución de tools: el loop host-side (`agentLoopOllama`) marca `streamComplete` con `hostManaged: true` y el webview ya no re-dispatcha esos tool calls (deja de re-leer los mismos archivos y re-inyectar el prompt duplicado hasta agotar el contexto).
  - Anti-loop activo: cap de 2 dispatch de tools por turno (`_toolCallDepth`) y cap de 2 re-inyecciones automáticas en `flushToolBatch` (`_toolReinjectCount`); el reset solo ocurre en envíos reales del usuario (`send(isAutoFollowUp)`).
  - Streams vacíos (0 tokens) ya no mueren en blanco: `agentLoopOllama` (por paso) y `streamFromRemoteApi` emiten `streamError` con causa útil.
  - Al agotar el presupuesto de 6 pasos, `finalReply` toma el último mensaje `assistant` real (no el resultado crudo de una tool) y avisa en el chat.
  - Regresión: `tests/agentLoopGuard.test.js` (5 tests, suite 57 en verde).

- **Agent Manager: runs terminados no se podían quitar:** `removeAgentRunTree` y `openAgentRunOutput` solo matcheaban `viewItem == agentRun`, pero los runs `done` usan `agentRunDone` — la basura de eliminación no aparecía para los agentes terminados. Cláusulas `when` ampliadas a ambos contextValues.

## [4.3.0] - 2026-09-24

### Added
- **Estándar de calidad TypeScript (ESLint + Prettier):** flat config `eslint.config.mjs` con typescript-eslint recommended; `.prettierrc` (4 espacios, single quotes, 110); scripts `lint`/`lint:fix`/`format`; `npm run verify` ahora = compile + lint + test. Baseline: 0 errores de lint; `no-explicit-any` queda como warning documentado (solo en límites MCP/glue interno).

### Fixed
- **compressMemory silencioso (T1):** el webview envía el historial en `history` pero el router leía `historyText` — la compresión memoria guardaba siempre `''`.
- **Contrato webview→host alineado con payloads reales (T1):** `sendPrompt` (+contextType/includeActiveFile), `approvePlan` ({plan,model,tabId} en vez de {approved}), `openDiff` ({code,filePath} en vez de {text}), `openFile` (relativePath), `discoverMcpTools`/`testMcpServer` (serverId/serverType/commandOrUrl), `toolExec` (+args), `saveSettings`.
- **`messageRouter` tipado con `WebviewToHostMessage` (T1):** cada case estrecha por discriminante; el compilador valida los campos que toca cada handler.

### Added
- **`GiskardResponse<T>` (T2):** envelope tipado del contrato REST de backend local aplicado en exec, /policy, memoria, grafo, sandbox list/read y `execCliCommand`.
- **Providers tipados (T3):** `ProviderModelsResponse` para NVIDIA NIM, DeepSeek, Kimi, Qwen, Ollama; envelope para backend local.
- **`no-explicit-any`:** 107 → 82 warnings; el restante es MCP (protocolo dinámico) y glue interno — decisión consciente, no deuda.

### Refactored
- **División de `media/chatView.js` (1.138 → 5 módulos ≤412 líneas, wave 7b):**
  - `chatState.js` (107) — registro DOM compartido, estado mutable y helpers puros.
  - `chatTabs.js` (296) — popover de modelos, sub-pestañas, tabs de settings, paleta.
  - `chatMessages.js` (198) — render de mensajes, plan card, historial, token counter.
  - `chatRouter.js` (412) — router de mensajes del host.
  - `chatView.js` (167) — wiring y `send()`.
  - Patrón: scope global compartido entre scripts (mismo modelo que `chatUtils.js`); orden de carga actualizado en `htmlShell.ts`; integridad verificada línea a línea (977=977).
- **`cells/promptHandlers.ts` (wave 9):** el orquestador `_handlePrompt` (~450 líneas) extraído con interfaz `PromptHost`. `chatWebview.ts` final: **382 líneas** (desde 1.762).
- **Streaming remoto migrado de verdad (wave 9):** la copia simplificada de `streamFromRemoteApi` en `streamManager.ts` (sin normalización de URL, sin truncado, sin timeouts) reemplazada por la implementación viva de chatWebview.
- **Descomposición del Monolito `chatWebview.ts` (1.762 → ~1.150 líneas, waves 0-6):**
  - `cells/streamManager.ts` — streaming SSE unificado (backend local, Ollama, API remota).
  - `cells/connectionsHandlers.ts` — ciclo de vida de conexiones (list/add/remove/reset/activate/test).
  - `cells/agentLoop.ts` — bucle agéntico local, reglas de proyecto, memoria, auto-verificación, compresión memoria y aprobación de planes.
  - `cells/diffHandlers.ts` — auto-aplicación de diffs, smart-apply, snapshots y revert.
  - `cells/knowledgeHandlers.ts` — skills de agentes y indexación del proyecto.
  - `cells/chatStateHandlers.ts` — ensamblado de modelos, settings, acciones CLI e historial de pestañas.
  - Patrón: células puras de `this` con contexto explícito (`StreamContext`, `AgentLoopContext`, etc.); el host conserva factories `_xxxCtx()`.
  - Registro de ventanas de contexto movido a `core/contextWindow.ts` (elimina import circular).

### Added
- **Contrato tipado `core/webviewContract.ts` + drift guard (`tests/webviewContract.test.js`):** fuente única de los mensajes postMessage TS↔webview; el compilador y el test detectan payloads/tipos sin contrato en ambos límites.
- **Setting `giskard-assistant.inlineCompletionModel`:** modelo configurable para Ghost Text / FIM (default `qwen2.5-coder:1.5b`).

### Fixed
- **Ctrl+L roto (wave 7a):** el host enviaba `injectCodeSnippet` pero el webview solo escuchaba `attachedContext` (tipo sin emisor). El listener maneja `injectCodeSnippet` con `contextBlock`.
- **Botones de ejecución muertos (wave 7a):** `executeAction` → `actionBtn` (canal vivo `execCliCommand rtk`) y ⚡Shell `executeShellCommand` → `toolExec` (backend local `/exec` enjaulado con approval gate).
- **Listeners muertos eliminados (wave 7a):** `memoryCompressed`, `policyError`, `setSelectedModel`, `stateRefreshed`, labels `settingsSaved`/`modelsLoaded`.
- **Router de mensajes extraído (wave 6b):** `cells/messageRouter.ts` despacha los ~35 tipos `WebviewToHostMessage` con dependencias explícitas.
- **Script `npm test` roto:** `node --test tests/` no expande directorios en Node 22 → glob `tests/*.test.js`.
- **Setting fantasma `ollamaBaseUrl`:** el código leía la clave inexistente `ollamaUrl`; el ajuste del usuario se ignoraba silenciosamente.
- **`clearContext` incompleto:** ahora también vacía el historial agéntico (`_tabHistory`) y resetea el límite de auto-corrección.
- **Contrato `webviewContract` desalineado:** shapes de `connectionTested`, `tool*Result`, `saveChatHistory`, `modelsList`, `mcpServersLoaded` corregidos a los payloads reales; tipos nuevos (`clearMessages`, `selectTheme`, `chatHistoryRestored`, `contextCleared`, `mcpTested`, `smitherySearchResults`).

## [4.2.6] - 2026-08-10

### Fixed
- **Aislamiento Total de Conexión por Sub-Chat y Modelo (`chatWebview.ts`):**
  - **Aislamiento 100% Independiente:** Cada pestaña de sub-chat (`Chat 1`, `Chat 2`, `Chat 3`...) resuelve su conexión destino analizando directamente la metadata del modelo seleccionado en dicha pestaña (`targetModel` ➔ `connGroup`).
  - **Sin Interferencia Global:** Se eliminó la dependencia de la conexión activa global del sidebar (`activeConn`) para ruteos de chat. Tener seleccionada la pestaña de NVIDIA NIM API en el sidebar ya no altera ni interfiere con las peticiones de `Chat 1` ruteadas al backend local de `Backend local`.

## [4.2.5] - 2026-08-10

### Fixed
- **Resolución de Tag de Modelo y Reset de Estado en `streamError` (`chatView.js` & `chatWebview.ts`):**
  - **Fix 1 (Reset de Estado DOM):** Al producirse un `streamError`, `chatView.js` resetea inmediatamente `currentBotMsgDiv = null` y `currentBotRawText = ''`, impidiendo que errores de conexión pasados o respuestas subsiguientes concatenen texto en la misma caja de mensaje.
  - **Fix 2 (Asignación de Tag de Modelo en Error):** `chatWebview.ts` envía `model: targetModel` en todos los mensajes de `streamError`, garantizando que la etiqueta que encabeza la caja refleje con precisión el modelo que falló (y no el modelo activo general del selector).
  - **Fix 3 (Aislamiento de Conexión Activa Remota):** La clasificación de fallback sólo marca un modelo como remoto si la etiqueta del proveedor coincide explícitamente con la conexión remota activa (`vendorTag === activeConn.tag`), evitando que modelos locales de Ollama (`hf.co/unsloth/...`) hereden el perfil de NVIDIA NIM API cuando la pestaña de NVIDIA está seleccionada.

## [4.2.4] - 2026-08-10

### Refactored
- **Limpieza de Cadenas Hardcodeadas de Puertos/IPs (`chatWebview.ts`):**
  - **Refactorización:** Se eliminaron las comprobaciones manuales de strings con puertos e IPs (`:3500`, `:11434`, `localhost`, `127.0.0.1`) en la selección de `connectorUrl`.
  - **Metadata de Conexión:** La resolución de la URL del backend se realiza directamente sobre el objeto `Connection` y la propiedad `type: 'local' | 'remote'` e `id` asignados al grupo del modelo (`connGroup.connectionUrl`).
  - **Compatibilidad:** Permite que `backend local` u `Ollama` funcionen transparentemente en cualquier puerto configurado o IP remota de red sin requerir código de puerto hardcodeado.

## [4.2.3] - 2026-08-10

### Fixed
- **Fix de conector bloqueado ("Pensando...") para modelos Ollama / HuggingFace:**
  - **Causa Raíz 1 (Precedencia de URL):** La expresión de `connectorUrl` mezclaba precedencia lógica enviando peticiones de modelos locales a URLs de API remota (p. ej. NVIDIA NIM), causando timeouts colgados en el streaming de red.
  - **Causa Raíz 2 (Reemplazo indebido en fallback):** `_streamFromOllamaFallback` sobreescribía los nombres de modelo que contenían `/` (como `hf.co/unsloth/Qwen-AgentWorld...`) sustituyéndolos por el primer modelo detectado localmente.
  - **Solución:** Se corrigió el cálculo de `connectorUrl` asegurando que siempre resuelva al conector local `http://localhost:3500` para modelos de Backend local, y se eliminó la substitución de nombres con `/` para respetar modelos de HuggingFace Hub en Ollama.

## [4.2.2] - 2026-08-10

### Fixed
- **Resolución Inteligente de Proveedores por Conexión (Fix de "API Key missing for hf.co/..."):**
  - **Causa Raíz:** En `chatWebview.ts`, la heurística previa `!targetModel.startsWith('local:')` clasificaba erróneamente cualquier modelo cuyo nombre no iniciara explícitamente por `"local:"` como un modelo de API Remota. Para los modelos de Ollama descargados desde HuggingFace Hub (p. ej. `hf.co/unsloth/Qwen-AgentWorld-35B-A3B-GGUF:Q3_K_M`), se extraía el prefijo `hf.co` como etiqueta de proveedor remoto y fallaba solicitando una API Key inexistente.
  - **Fix Implementado:** Se introdujo `_modelConnectionMap` en `GiskardChatWebviewProvider`. Al cargar la lista de modelos (`_sendModelsList`), el webview asocia dinámicamente cada modelo a su grupo de conexión (`Backend local`, `Ollama`, `NVIDIA NIM`, `OpenAI`, `DeepSeek`, etc.).
  - **Ruteo Dinámico:** Si el modelo pertenece a la conexión local de `Backend local` u `Ollama`, se rutea localmente sin solicitar API Key remota. Si pertenece a una conexión remota (p. ej. `NVIDIA NIM`), se utilizan las credenciales de dicho perfil.
  - **Aumento de Timeout Remoto:** Se incrementó el tiempo de espera inicial en la API remota de 12s a 60s para acomodar modelos grandes o de razonamiento.

## [4.2.1] - 2026-08-10

### Fixed
- **Chat Model Popover — "No hay modelos disponibles" bug eliminado:** El popover del selector de modelos en el chat mostraba el mensaje de error aunque los modelos estuvieran marcados con ✓ en el árbol "Active LLM Models". Causa raíz: `_sendModelsList()` enviaba la lista `enabledModels` del store, que estaba vacía si el usuario nunca había hecho click/toggle manual sobre ningún modelo.
  - **`connectionStore.ts`**: Añadido método `setEnabledModels(models: string[])` para establecer la lista completa de modelos habilitados en un solo paso (bulk-set).
  - **`chatWebview.ts`**: Implementado **auto-seed** en `_sendModelsList()`: si `enabledModels` está vacío pero hay modelos disponibles de proveedores activos (`allFlatModels`), se habilitan todos automáticamente y se notifica al webview con `setEnabledModels`. El `postMessage` de `setEnabledModels` ahora se envía después del fetch de red, reflejando el estado real (incluyendo los auto-habilitados).

---

Registro cronológico de cambios, funciones e integraciones del proyecto **Giskard Assistant** desde la versión v1.0.0.

## [4.2.0] - 2026-08-06

### Agregado & Reestructuración de Arquitectura
- **Arquitectura Modular Multiproveedor (`src/core/providers/`):**
  - Creación del ruteador maestro y módulos clientes independientes para **NVIDIA NIM** (`nvidiaProvider.ts`), **DeepSeek** (`deepseekProvider.ts`), **Moonshot Kimi** (`kimiProvider.ts`), **Qwen / DashScope** (`qwenProvider.ts`), **Backend local** (`el proveedor local`) y **Ollama Local** (`ollamaProvider.ts`).
- **Streaming Directo Autenticado para APIs Remotas (`_streamFromRemoteApi`):**
  - Transmisión en tiempo real SSE vía `/v1/chat/completions` con soporte nativo de Bearer Tokens en SecretStorage (OS Keychain).
- **Captura e Integración de Razonamiento Lógico (`reasoning_content`):**
  - Procesamiento y renderizado fluido de cadenas de pensamiento para modelos de razonamiento avanzado como `openai/gpt-oss-120b` (NVIDIA NIM) y DeepSeek-R1.
- **Ediciones *In-Place* en el Mismo Archivo Fuente:**
  - Sustitución de pestañas divididas `vscode.diff` por aplicación directa de cambios dentro de la pestaña activa del editor de VS Code, activando decoraciones nativas de Git/VSCode.
- **Integración Nativa MCP SSE (Puerto 3070):**
  - Descubrimiento e inspección de herramientas de filesystem e imágenes en 130ms mediante Handshake SSE evento-respuesta (`initialize` + `tools/list`).
- **Categorías Colapsables y Tagging Dinámico en Selector de Modelos:**
  - Listas colapsables `<details>` y `<optgroup>` clasificando modelos según proveedor activo (`NVIDIA`, `DEEPSEEK`, `KIMI`, `BACKEND LOCAL`, `OLLAMA`) y permitiendo uso combinado local/remoto.
- **Daemon Nativo Linux Systemd para `backend local`:**
  - Registro e integración de `servicio del backend local` como daemon de usuario nativo en Linux.

---

## [3.9.0] - 2026-07-31

### Refactorización de Arquitectura
- **Desacoplamiento Total Backend/Frontend:**
  - Limpieza completa del System Prompt en `backend local` eliminando reglas de maquetación y formateo CSS/UI.
  - Traslado del formateo visual, maquetación de listas, protección de bloques de código y envoltorio de árboles ASCII (`├──`, `└──`) a `giskard-assistant` (`media/chatView.js`).

---

## [3.8.0] - 2026-07-31

### Agregado
- **Demostración Interactiva Automática en Vivo (`backend local runLiveDemo`):**
  - Autocompletado del chat, activación de envio en tiempo real y transmisión de tokens visible en vivo sobre la ventana de VSCode.

---

## [3.7.0] - 2026-07-31

### Agregado
- **Apertura y Enfoque Automático de la Barra de Chat:**
  - Auto-ejecución del comando `openChat` al activar la extensión para desplegar de inmediato el panel lateral del chat en la interfaz visible de VSCode.

---

## [3.6.0] - 2026-07-31

### Agregado
- **Botón de Detener Generación (`[ 🛑 Detener ]`):**
  - Implementación de `AbortController` y señal de cancelación en tiempo real en la extensión para abortar la generación del modelo inmediatamente si entra en bucle.
- **Alternancia de Botón Enviar / Detener:**
  - Alternancia dinámica del botón `Enviar ⚡` a `🛑 Detener` durante la transmisión SSE de tokens.

---

## [3.5.0] - 2026-07-31

### Corregido
- **Protección de Bloques de Código en Preprocesador:**
  - Separación de fragmentos de código (` ```...``` `) para evitar la alteración o colapso de saltos de línea y árboles ASCII de archivos.
- **Ajuste de Encabezados dentro de Cajas de Pensamiento (`<think>`):**
  - Estilizado de `h1-h4` dentro de `.think-content` con tipografía pequeña y proporcional para evitar que los títulos corten la traza.
- **Formateo Estricto de Listas Ordenadas en Prosa:**
  - Forzado de saltos de línea antes de subpuntos numerados (`1.`, `2.`, `3.`) para garantizar el renderizado de listas `<ol>` en Markdown.

---

## [3.4.0] - 2026-07-31

### Agregado
- **Bloques de Código y Shell Colapsables (`<details class="code-box" open>`):**
  - Encabezado interactivo `▶ 💻 Código / Shell (Ocultar/Mostrar)` para replegar/desplegar bloques de código de 1 clic.
- **Scroll Interno en Cajas de Pensamiento (`<think>`):**
  - Límite de altura `max-height: 180px` con scroll vertical interno en `.think-content`.
- **Scroll Inteligente Vertical y Horizontal en Código / Terminal:**
  - Límite de altura `max-height: 320px` con `overflow-y: auto` y `overflow-x: auto` en elementos `<pre>`.

---

## [3.3.0] - 2026-07-31

### Agregado
- **Detección Automática del Proyecto Activo en VSCode:**
  - Lectura en tiempo real de `vscode.workspace.workspaceFolders[0]`.
  - Inyección del prefijo contextual `[Proyecto Abierto en VSCode: <NombreProyecto> (<RutaAbsoluta>)]` en cada prompt.
- **Auto-Montaje de Workspace en Backend:**
  - Emisión automática del comando `/workspace/mount` hacia `backend local` para autorizar la lectura y construcción del árbol de archivos en el Sandbox Jail.

---

## [3.2.0] - 2026-07-31

### Agregado
- **Personalización de Globos de Chat Independientes:**
  - Selector de color de fondo para Burbujas de Usuario (`.msg.user`).
  - Selector de color de fondo para Burbujas de IA (`.msg.bot`).
  - Selector de color de fondo para Cajas de Razonamiento (`details.think-box`).
- **Presets de Color de 1 Clic:**
  - Blanco Minimal (`#f8fafc` / `#ffffff`)
  - Neón Cyan (`#e0f2fe` / `#38bdf8`)
  - Matrix Emerald (`#ecfdf5` / `#34d399`)
  - Cyberpunk (`#faf5ff` / `#c084fc`)

---

## [3.1.0] - 2026-07-31

### Cambiado
- **Limpieza de Interfaz:**
  - Eliminado el selector redundante "Tema & Color de Texto" de la Pestaña 1 en favor de la pestaña dedicada "Paleta & Estilos".

---

## [3.0.0] - 2026-07-31

### Agregado
- **Pestaña Dedicada de Estilos "Paleta & Estilos":**
  - Adición de la tercera pestaña en el modal de Ajustes.
  - Selectores de color en tiempo real para texto principal, encabezados H1-H4 y bordes de acento.

---

## [2.9.0] - 2026-07-31

### Corregido
- **Limpieza de Maquetación Modal:**
  - Eliminación de etiquetas HTML duplicadas en el modal de Ajustes.

---

## [2.8.0] - 2026-07-31

### Agregado
- **Tema Blanco Minimalista (Estilo Antigravity):**
  - Tipografía clara en `#ffffff` / `#f8fafc` sobre fondos oscuros limpios.
  - Reducción de elementos gráficos pesados para una estética sobria.
- **Renderizado Independiente de Tablas Markdown:**
  - Función de preprocesamiento para separar tablas pegadas en filas HTML limpias.
  - Corrección de palabras unidas y listas numeradas dentro de párrafos.

---

## [2.7.0] - 2026-07-31

### Corregido
- **Gatillo Automático de Carga de Modelos:**
  - Consulta automática al endpoint `/ollama/models` al abrir el modal de ajustes.
  - Garantía de lista de modelos locales (`qwimi-k2.6:distill`, `qwen3-coder:30b`, `phi4:14b`, `aya-expanse:8b`).

---

## [2.6.0] - 2026-07-31

### Corregido
- **Filtro de Cajas Negras Vacías:**
  - Detección y ocultamiento automático de bloques de código vacíos (`!codeText.trim()`).
  - Inyección de regla en System Prompt para obligar a la IA a emitir comandos ejecutables en bloques ` ```bash `.

---

## [2.5.0] - 2026-07-31

### Agregado
- **Preprocesador Inteligente de Markdown (`preprocessMarkdown`):**
  - Formateo de tokens recibidos por SSE Stream.
  - Inserción de saltos de línea automáticos antes de títulos `##`, listas numeradas y bloques de código ` ```bash `.

---

## [2.4.0] - 2026-07-30

### Agregado
- **Soporte de Contexto de 128K Tokens:**
  - Contador de tokens en tiempo real hasta 131,072 tokens para modelos de razonamiento (`qwimi-k2.6:distill`).
- **Gestor Visual de Políticas de Comandos:**
  - Badges interactivos `[✖]` y `[+ Permitir]` para administrar comandos autorizados en `backend local`.

---

## [2.3.0] - 2026-07-29

### Agregado
- **Integración con indexación:**
  - Botón para indexar el grafo de conocimiento del proyecto.

---

## [2.2.0] - 2026-07-29

### Agregado
- **Command Policy Manager en Ajustes:**
  - Control de comandos autorizados para la ejecución en Sandbox Jail.

---

## [2.1.0] - 2026-07-28

### Agregado
- **Ejecución en Shell Integrada de VSCode:**
  - Botones "Ejecutar en Shell" en los bloques de código.
  - Creación y enfoque automático de Giskard Terminal.

---

## [2.0.0] - 2026-07-28

### Agregado
- **Aprobación de Cambios por Diff Nativo de VSCode:**
  - Botón "Ver Diff en VSCode" que invoca `vscode.diff`.
- **Caja de Razonamiento Auto-Colapsable:**
  - Desplegable interactivo "Pensamiento de la IA (Ocultar/Mostrar)".

---

## [1.5.0] - 2026-07-27

### Agregado
- Rediseño del modal de Ajustes en 2 pestañas organizadas ("Local & Visibilidad" vs "API Remota & Keys").

---

## [1.4.0] - 2026-07-27

### Agregado
- Agrupación y etiquetado de modelos por tipo de conexión (Badges OLLAMA vs CLI).

---

## [1.3.0] - 2026-07-27

### Agregado
- Filtros de visibilidad de modelos mediante casillas de verificación en Ajustes.

---

## [1.2.0] - 2026-07-26

### Agregado
- Poblamiento dinámico del selector de modelos desde el endpoint `/ollama/models`.

---

## [1.1.0] - 2026-07-26

### Agregado
- Integración del parser local `marked.min.js` para renderizado de GitHub Markdown enriquecido.

---

## [1.0.0] - 2026-07-25

### Agregado
- **Commit Inicial de la Extensión Soberana Giskard Assistant:**
  - Webview Panel dedicado en la barra lateral de VSCode.
  - Conexión soberana REST + SSE Streaming con el daemon `backend local` en `http://localhost:3500`.
