# Arnés de evaluación — giskard-assistant

Mide **éxito de tarea**, no "el modelo respondió algo". Cada tarea tiene un
resultado verificable por código; no hay juez-LLM (un modelo evaluando a otro
no es una medida, es otra opinión).

## Correr

```bash
# CI / self-test del arnés: proveedor stub, sin red, sin API key
npm run eval:stub

# Modelo real (Ollama local, endpoint OpenAI-compatible).
# --repeat 2: una corrida aislada no es evidencia; tarea PASS = pasa TODAS.
node evals/run.mjs --base-url http://localhost:11434/v1 --model qwen2.5-coder:7b --repeat 2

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
| `comprehension` | Entiende el código que se le da | Palabras/frases requeridas y **prohibidas** (anti-alucinación). Por diseño **no ejecuta tools**: el código va inline y el prompt prohíbe emitir tool calls (el uso de tools es la familia `agentic`) |
| `exact-edit` | Emite una edición aplicable | Se aplica con `core/textEdits` (byte-exacto) sobre una copia y se corre el `check` del fixture |
| `json` | Obedece un contrato de salida | Se parsea el JSON y se valida tipo/valor por campo (incluido `null`) |
| `agentic` | Usa tools antes de responder | `core/agentLoopCore` real + ejecutor de solo lectura enjaulado; exige `toolRuns >= 1` |

## Repetición e inestabilidad

`--repeat N` corre cada tarea N veces. Una tarea pasa solo si pasa **todas**
las repeticiones; el resultado lista `FLAKY` cuando pasa algunas y el resumen
imprime `inestables: …`. La ley es simple: una corrida aislada no es
evidencia (temperatura 0 no garantiza determinismo en todos los motores).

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

## Corridas reales (arnés v2, 10 tareas, `--repeat 2`, 2026-11-11)

| Modelo | Tareas | Runs | Punto débil |
|---|---|---|---|
| `qwen2.5-coder:7b` | **9/10 (90%)** | 18/20 | evalúa mal `describe([1, 2])` (dice "suma de 1 numeros") |
| `deepseek-coder-v2:lite` | **6/10 (60%)** | 12/20 | no usa tools (agentic 0/2) y falla ambas ediciones |
| `qwen2.5:0.5b-instruct` | **1/10 (10%)** | 2/20 | no emite payloads, inventa `src/index.js`, pone `tests: 0` en vez de `null` |

Las corridas del arnés v1 (4 tareas) están en `results/v1-4tareas/` y no son
comparables: distinto conjunto de tareas.

Con 10 tareas ya separa tres niveles y señala puntos débiles concretos, pero
para el gate de 1.0 (ADR 43) faltan tareas y repetir en otros proveedores
(NIM, DeepSeek, Anthropic) — no solo Ollama.

## Limpieza

Las ediciones se aplican en `.sandbox/eval/<run-id>/` (ignorado por git) y se
borran al terminar. El fixture nunca se modifica.
