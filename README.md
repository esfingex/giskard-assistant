# 🤖 Giskard Assistant — AI Assistant for VS Code

[![Version](https://img.shields.io/badge/version-0.9.0-orange.svg)](CHANGELOG.md)
[![Estado](https://img.shields.io/badge/estado-beta%20(pre--1.0)-orange.svg)](CHANGELOG.md)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![VS Code](https://img.shields.io/badge/VS%20Code-^1.80.0-blue.svg)](package.json)

**Giskard Assistant** es una extensión multiproveedor para Visual Studio Code diseñada para potenciar la programación asistida por Inteligencia Artificial de forma privada, versátil y de alto rendimiento.

Integra directamente modelos locales (**Ollama**), el backend en Rust Axum (**giskard-sys** en puerto 3500), y proveedores de IA remotos de última generación (**NVIDIA NIM**, **DeepSeek**, **Moonshot Kimi**, **Qwen/DashScope**, **OpenAI**, **Anthropic Claude**, **Google Gemini**).

---

## ⚠️ Estado: beta (pre-1.0)

Esta extensión se usa a diario y pasa 456 tests unitarios + tsc + eslint en
cada push, pero **el número de versión se renumeró a `0.9.x` a propósito**:
la línea `4.x` anterior no describía madurez medida. Antes de 1.0 falta una
batería de evaluación de tareas reales (tasa de éxito por modelo) y E2E
automatizado en CI.

### Qué no hace todavía

- **No garantiza que la tarea se complete.** Es un arnés: la calidad de la
  respuesta depende del modelo que conectes. Modelos chicos o "de razón"
  pueden alucinar análisis, inventar métricas o corromper traducciones.
- **La eval existe pero no corre en CI.** `evals/` tiene 10 tareas v2
  (`npm run eval` real, `npm run eval:stub` sin modelo) con resultados en
  `evals/results/HISTORY.md`; solo hay mediciones de 3 modelos locales y
  ninguna gatea el merge.
- **El índice del backend (giskard-sys) no excluye `*.log` server-side**;
  el cliente avisa pero el patrón no aplica al índice.
- **El contrato de settings aún puede moverse** entre `0.9` y `1.0`.

---

## 🌟 Características Principales

### 1. 🤖 Ruteador Multiproveedor
* **Modelos Locales (Ollama & Giskard-Sys):** Ejecuta modelos locales en tu hardware (`qwen3-coder:30b`, `phi4:14b`, `aya-expanse:8b`, `deepseek-r1`, `gpt-oss:20b`).
* **Proveedores Remotos Autenticados:** Streaming directo vía Server-Sent Events (SSE) autenticado de forma segura mediante **SecretStorage** (Keychain del SO) sin almacenar claves en texto plano.
* **Badges y Clasificación por Capacidades:** Clasificación automática de modelos según sus capacidades:
  - 🧠 **Razonamiento Profundo** (`thinking`)
  - 🛠️ **Herramientas y Código** (`tools`)
  - 👁️ **Visión Multimodal** (`vision`)
  - 🧩 **Vectores y Embeddings** (`embedding`)

### 2. 💬 Multichat en Paralelo con Sub-Pestañas Internas
* Abre múltiples hilos de conversación simultáneos en el mismo panel lateral con la barra de sub-pestañas.
* Configura un modelo de IA distinto para cada pestaña (ej. Chat 1 con `deepseek-r1`, Chat 2 con `qwen2.5-coder:1.5b`).

### 3. 📝 Edición *In-Place* y Aplicación Directa de Código
* **Aplicación en 1-Click:** Aplica las sugerencias de código de la IA directamente sobre el archivo activo en el editor de VS Code.
* **Decoraciones Nativas:** Aprovecha el sistema de control de cambios (Undo/Redo) e inspección de diferencias nativas de VS Code.
* **Identificación Automática de Archivos:** Detección automática de la ruta del archivo fuente en comentarios de código (`// src/extension.ts`).

### 4. 💡 Visualizador de Pensamiento y Cadenas de Razonamiento (`<think>`)
* Cajas desplegables interactivas `<details class="think-box">` para inspeccionar la cadena de razonamiento lógico en tiempo real para modelos como DeepSeek-R1 y GPT-OSS.

### 5. 🛠️ Protocolo MCP (Model Context Protocol) & Herramientas
* **Integración MCP Stdio & SSE:** Conexión nativa con servidores MCP (Filesystem, GitHub, Smithery Registry).
* **Tool Bridge:** Lectura/Escritura atómica de archivos del workspace y ejecución enjaulada de comandos terminales autorizados.

### 6. 🕸️ Memoria BCF & Indexación Grafo Graphify
* **Alicanto CaveMem:** Compresión inteligente de historial en formato BCF.
* **Graphify LTM:** Indexación de estructura de código y relaciones de proyectos mediante grafos de conocimiento SQLite.

### 7. 🎨 Personalización Visual & Temas de Color
* Selector dinámico con 4 presets de color instantáneos:
  - 🌙 **Cyberpunk Dark**
  - 🔮 **Deep Neon Glassmorphic**
  - ☀️ **Clean Studio Light**
  - 🌌 **Midnight Emerald**
* Paleta interactiva para ajustar en tiempo real los colores de texto, encabezados `H1-H4`, bordes de acento y burbujas de chat.

### 8. ⌨️ Atajo Global `Ctrl+Shift+L` para Contexto de Código
* Presiona **`Ctrl+Shift+L`** en cualquier archivo del editor para adjuntar instantáneamente las líneas seleccionadas o el bloque activo directamente a la consulta del chat.

---

## 🏗️ Arquitectura del Proyecto

```text
giskard-assistant/
├── media/                       # Webview (Vanilla JS): chat, tools, parser, markdown, conexiones, MCP
├── src/
│   ├── extension.ts             # Punto de entrada y registro de comandos/vistas
│   ├── adapters/                # Host VS Code: chatWebview, promptHandlers, messageRouter,
│   │   │                        # toolHandlers/toolCheck/toolExec, agentLoop, mcpClient, htmlShell
│   │   └── stream/              # SSE por backend: remote, ollama, giskardSys, http, thinking
│   └── core/                    # Células puras: agentLoopCore, agentBudget, toolCalls, toolGrammar,
│       │                        # execSandbox, security, exclusions, contextWindow, chatTransport
│       └── providers/           # Ruteador e integraciones: NVIDIA, DeepSeek, Kimi, Qwen, OpenAI,
│                                # Anthropic, Gemini, OpenRouter, OpenCode, Giskard-Sys, Ollama
├── tests/                       # 456 tests unitarios/E2E de núcleo (node --test) + fixtures
├── scripts/uitest/              # Arnés E2E con Chrome/CDP, proveedor fake, escenarios
├── evals/                       # Eval harness v2 (10 tareas) y resultados (HISTORY.md)
├── package.json                 # Manifiesto de extensión y contribuciones de VS Code
└── tsconfig.json                # Configuración TypeScript (strict)
```

---

## 🛠️ Instalación y Requisitos

### Requisitos Previos
* **Visual Studio Code** `v1.80.0` o superior.
* **Node.js** `v18+` y `npm`.
* *(Opcional)* Instancia local de **Ollama** (`http://127.0.0.1:11434`) o servidor **Giskard-Sys** (`http://localhost:3500`).

### 1. Instalación mediante Archivo VSIX
Para instalar directamente el paquete compilado `.vsix`:

```bash
code --install-extension giskard-assistant-0.9.0.vsix --force
```

### 2. Compilación Manual (Desarrollo)

```bash
# 1. Clonar o navegar al directorio del proyecto
cd giskard-assistant

# 2. Instalar dependencias
npm install

# 3. Compilar código TypeScript
npm run compile

# 4. Generar paquete .vsix
npm run package
```

Para probar la extensión en un entorno de desarrollo interactivo de VS Code, presiona **`F5`** en VS Code para abrir una instancia de **Extension Development Host**.

---

## ⚙️ Comandos Disponibles

| Comando ID | Descripción / Función |
| :--- | :--- |
| `giskard-assistant.openChat` | Abre el Chat interactivo en el panel lateral principal de VS Code. |
| `giskard-assistant.openChatTab` | Abre una pestaña de Chat independiente en el editor principal. |
| `giskard-assistant.attachCodeToChat` | Adjunta el código o selección actual al chat (**`Ctrl+Shift+L`**). |
| `giskard-assistant.addModelOrConnection` | Abre el asistente interactivo para agregar modelos o conexiones IA. |
| `giskard-assistant.toggleConnectionActive` | Activa o desactiva un perfil de conexión IA guardado. |
| `giskard-assistant.toggleModelForChat` | Habilita/Deshabilita un modelo para la lista del chat. |
| `giskard-assistant.manageApiKey` | Gestiona claves de API y tokens de forma segura en SecretStorage. |
| `giskard-assistant.filterCapabilities` | Filtra el árbol de modelos por capacidad (🧠 🛠️ 👁️ 🧩). |
| `giskard-assistant.searchModels` | Busca modelos por nombre o término en el árbol lateral. |
| `giskard-assistant.addMcpServerTree` | Agrega un nuevo servidor MCP (stdio / sse). |
| `giskard-assistant.testMcpServerTree` | Prueba la conexión y descubre herramientas de un servidor MCP. |
| `giskard-assistant.selectThemeTree` | Aplica un tema visual a la interfaz del Chat. |
| `giskard-assistant.syncState` | Sincroniza el estado global de conexiones y modelos. |

---

## 🔧 Opciones de Configuración

Puedes personalizar la extensión mediante los ajustes de VS Code (`settings.json`):

```json
{
  "giskard-assistant.connectorUrl": "http://localhost:3500",
  "giskard-assistant.ollamaBaseUrl": "http://localhost:11434",
  "giskard-assistant.defaultModel": "auto",
  "giskard-assistant.clientId": "vscode-assistant",
  "giskard-assistant.maxToolRounds": 24,
  "giskard-assistant.maxToolContextTokens": 0,
  "giskard-assistant.autoSync": true,
  "giskard-assistant.language": "es"
}
```

`giskard-assistant.maxToolContextTokens` es el límite real del bucle de tools:
los tokens que puede ocupar el contexto acumulado (archivos leídos, listados,
búsquedas) en cada ronda. `0` = automático según la ventana del modelo: 35% del
prompt disponible en proveedores remotos y 75% en giskard-sys, que no conserva
historial. Si el contexto no cabe, se conservan los resultados más recientes y
se listan las rutas omitidas para que el modelo pueda volver a pedirlas.

`giskard-assistant.maxToolRounds` es solo un fusible anti-bucle: cuántas rondas
automáticas puede encadenar el modelo por mensaje del usuario. El valor por
defecto es 24 y el rango válido 1-50. No recorta el contexto; solo detiene un
bucle patológico que nunca termina de pedir tools.

---

## 🔁 Publicación automática a GitHub

El repo de trabajo vive en Forgejo; GitHub publica solo el código (sin
planificación interna ni configuración de CI/hooks del repo privado). Un
workflow de Forgejo Actions (`.forgejo/workflows/sync-github.yml`) se dispara
en cada push a `main` y además los domingos 04:00: filtra `.planning/`,
`.giskard/`, `.sandbox/`, `.archify/`, `.forgejo/`, `.githooks/` y `.github/`,
y empuja *fast-forward* a GitHub saliendo por el túnel SOCKS5 de Cloudflare
WARP. El runner corre en modo host (sin Docker) en el servidor.

---

## 📄 Licencia

Este proyecto está licenciado bajo la **GNU General Public License v3.0 (GPL-3.0)**. Consulta el archivo [LICENSE](LICENSE) para obtener más información.
