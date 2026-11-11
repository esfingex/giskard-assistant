# Arnés de evaluación — giskard-assistant

Mide **éxito de tarea**, no "el modelo respondió algo". Cada tarea tiene un
resultado verificable por código; no hay juez-LLM (un modelo evaluando a otro
no es una medida, es otra opinión).

## Correr

```bash
# CI / self-test del arnés: proveedor stub, sin red, sin API key
npm run eval:stub

# Modelo real (Ollama local, endpoint OpenAI-compatible)
node evals/run.mjs --base-url http://localhost:11434/v1 --model qwen2.5-coder:7b

# Proveedor remoto: la key va por entorno, nunca por argumento
EVAL_BASE_URL=https://api.deepseek.com EVAL_MODEL=deepseek-chat EVAL_API_KEY=... npm run eval

# Una sola tarea, o exigir una tasa mínima (exit 1 si baja)
node evals/run.mjs --base-url ... --model ... --task exact-edit-sign --min-rate 0.8
```

Cada corrida escribe `evals/results/<timestamp>__<modelo>.json` (detalle por
check) y añade una fila a `evals/results/HISTORY.md` (append-only).

## Por qué esto existe

Antes de la wave 050 no había ninguna medida de tarea. El test más cercano
comprobaba `len(ai_response) > 20` y ni siquiera corría en CI. Sin una tasa de
éxito, "no siempre hace bien el trabajo" es una sensación y ninguna versión
—alta o baja— es defendible.

## Familias

| Familia | Qué mide | Cómo se verifica |
|---|---|---|
| `comprehension` | Entiende el código que se le da | Palabras/frases requeridas y **prohibidas** (anti-alucinación) |
| `exact-edit` | Emite una edición aplicable | Se aplica con `core/textEdits` (byte-exacto) sobre una copia y se corre el `check` del fixture |
| `json` | Obedece un contrato de salida | Se parsea el JSON y se valida tipo/valor por campo |
| `agentic` | Usa tools antes de responder | `core/agentLoopCore` real + ejecutor de solo lectura enjaulado; exige `toolRuns >= 1` |

El transporte es el del producto: `out/core/chatTransport.js` (endpoint,
body, SSE, `finish_reason`). Si el transporte cambia, el eval lo ve.

## Reglas de atribución (no negociables)

- Falla el transporte → `kind: transport`. No es culpa del modelo.
- El modelo no emite el artefacto (tool call / JSON) → fallo del modelo
  (`no-payload`), porque no siguió el protocolo.
- El artefacto es correcto y el check pasa → PASS. Nada más da PASS.
- **Nunca** se sube la nota de una tarea para que un modelo pase. Si una tarea
  es injusta, se cambia la tarea y se documenta en el commit.

## Añadir una tarea

`evals/tasks/<id>.json`:

```json
{
  "id": "mi-tarea",
  "family": "comprehension",
  "fixture": "buggy-calculator",
  "context": ["index.js"],
  "prompt": "…",
  "checks": [{ "kind": "text", "contains": ["addAll"], "absent": ["no hay bug"] }],
  "stub": ["respuesta canónica para el self-test"]
}
```

Reglas:

1. El fixture es **inmutable**: si el bug desaparece, la tarea deja de medir.
2. El check debe ser objetivo y determinista (texto, JSON, archivo, exit code).
3. Toda tarea necesita `stub` para que `npm run eval:stub` siga verde en CI.
4. `tests/evalHarness.test.js` valida forma, id único y familia.

## Checks disponibles

- `text`: `contains`, `absent`, `anyOf` (grupos de alternativas), `regex`.
- `json`: `required` (tipos), `equals` (valores).
- `edit`: `file`, `contains`, `absent`, `run` (comando en la copia del fixture).
- `tools`: `min`, `actions` (solo familia `agentic`).

## Primera corrida real (2026-11-11, arnés v1, 4 tareas)

| Modelo | Éxito | Fallo dominante |
|---|---|---|
| `qwen2.5-coder:7b` | **4/4 (100%)** | — |
| `deepseek-coder-v2:lite` | **1/4 (25%)** | inventa `src/index.js`, no usa tools, responde con tool call cuando se le pide JSON |
| `qwen2.5:0.5b-instruct` | **0/4 (0%)** | no emite payloads, no usa tools, alucina ruta |

Con 4 tareas esto es un **smoke eval**, no un benchmark: discrimina modelos
malos de buenos, pero no distingue dos modelos buenos. Para el gate de 1.0
(ADR 43) hacen falta 8-12 tareas y al menos 2 corridas por modelo.

## Limpieza

Las ediciones se aplican en `.sandbox/eval/<run-id>/` (ignorado por git) y se
borran al terminar. El fixture nunca se modifica.
