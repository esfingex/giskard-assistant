# Eval history — giskard-assistant

Append-only. Cada fila es una corrida real (las corridas stub no se registran).
Tarea PASS = pasó TODAS las repeticiones (`--repeat`).

Las corridas del arnés v1 (4 tareas) quedan archivadas en `v1-4tareas/` y no son
comparables con las de v2 (10 tareas): distinto conjunto de tareas.

| Fecha | Label | Modelo | Tareas | Runs | Familias |
|---|---|---|---|---|---|
| 2026-11-11 04:38 | ollama-local | qwen2.5-coder:7b | 9/10 (90%) | 19/20 runs | agentic 2/2 · comprehension 3/4 · exact-edit 2/2 · json 2/2 · flaky: comprehension-describe |
| 2026-11-11 04:38 | ollama-local | qwen2.5-coder:7b | 9/10 (90%) | 18/20 runs | agentic 2/2 · comprehension 3/4 · exact-edit 2/2 · json 2/2 |
| 2026-11-11 04:39 | ollama-local | deepseek-coder-v2:lite | 6/10 (60%) | 12/20 runs | agentic 0/2 · comprehension 4/4 · exact-edit 0/2 · json 2/2 |
| 2026-11-11 04:39 | ollama-local | qwen2.5:0.5b-instruct | 1/10 (10%) | 2/20 runs | agentic 0/2 · comprehension 1/4 · exact-edit 0/2 · json 0/2 |
