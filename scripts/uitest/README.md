# Harness de UI real (CDP) — Giskard Assistant

Maneja una ventana **real** de VS Code por el Chrome DevTools Protocol: sin
Selenium, sin `xdotool`, sin Wayland de por medio. Sirve para validar el flujo
completo (prompt → tool → tarjeta → aprobación → archivo) contra el webview de
verdad, no contra un DOM simulado.

## Por qué

En Wayland no se puede inyectar puntero (`xdpyinfo`/`xdotool` fallan silencioso)
y el webview vive en un OOPIF que no se toca desde el frame del workbench. El
CDP resuelve las dos cosas: eventos `Input.*` (trusted) y `Runtime.evaluate`
sobre el contexto interno del webview.

## Levantar la ventana

```bash
code \
  --user-data-dir=/tmp/giskard-ui-profile \
  --extensions-dir=/tmp/giskard-ui-profile/ext \
  --ozone-platform=x11 \
  --disable-workspace-trust \
  --remote-debugging-port=9222 \
  --new-window /ruta/al/workspace

code --user-data-dir=/tmp/giskard-ui-profile \
     --extensions-dir=/tmp/giskard-ui-profile/ext \
     --install-extension ./giskard-assistant-0.9.0.vsix --force
```

## Scripts

Todos usan `CDP_PORT` (por defecto `9222`).

| comando | qué hace |
|---|---|
| `node scripts/uitest/cdp.mjs <match> <expr>` | evalúa JS en el conteo indicado (por URL) y lo imprime |
| `node scripts/uitest/feval.mjs <match> <expr> [ctx]` | evalúa **dentro del `#active-frame`** del webview (donde corre el chat) |
| `node scripts/uitest/keys.mjs palette "<texto>"` | `Ctrl+Shift+P` + texto + Enter, con eventos de teclado reales |
| `node scripts/uitest/drive.mjs <match> send "<prompt>"` | escribe el prompt y hace clic en Send (mouse trusted) |
| `node scripts/uitest/drive.mjs <match> click-text "Aprobar"` | clic real en un botón por texto visible |

### Encontrar el target correcto

```bash
curl -s localhost:9222/json/list | python3 -c "
import sys,json
for t in json.load(sys.stdin):
    if t['type']=='iframe': print(t['url'][:110])
"
```

Los webviews aparecen como `type: iframe`, con `purpose=webviewView` (sidebar) o
sin purpose (pestaña de editor). El `contentDocument` del `#active-frame` es el
DOM de la extensión.

### Leer estado interno del chat

```bash
CDP_PORT=9222 node scripts/uitest/feval.mjs <id> \
  "JSON.stringify({tabs:_subTabs.map(t=>({id:t.id,g:t.isGenerating})), batch:_readFilesBatch.length})" 3
```

El `3` final es el contexto de ejecución del frame interno (se descubre con
`SHOW_CTX=1`; los ids cambian en cada arranque).

## Lo que esto ya encontró

- `sendBtn.addEventListener('click', send)` pasaba el `MouseEvent` como
  `isAutoFollowUp`: el loop de tools moría en el primer `read_file` (wave 070).
- `handlePrompt` exigía `getView()`: el chat en pestaña no enviaba nada (071).
- 24 × `list_dir` idénticas hasta el tope (072).
- Explorar abría un archivo por cada `read_file` (073).
- El system prompt pedía pegar el código en vez de `write_file` (074).
- Dos `<tool_call>` sin cierre + JSON con `\d` inválido: la escritura se perdía (075).
- El scroll seguía calculándose antes del render (076).

## Límites

- Es un harness de **desarrollo**: usa un perfil aparte, no tu ventana.
- No valida teclado/mouse físico: inyecta eventos CDP, que es lo que evalúa el
  handler igual (los `isTrusted` son reales).
- El servidor de modelo puede ser falso (determinista) o real (NIM/OpenRouter),
  según lo que se quiera medir.

## Cassettes de proveedor (patrón @opencode/http-recorder)

Grabar la respuesta real una vez y reproducirla determinista, validando además
que el **request** no cambió. Sin depender de NIM/OpenRouter en cada corrida.

```bash
# 1) grabar (una vez, con la UI real apuntando a este server)
node scripts/uitest/fake-provider.mjs --record --dir tests/cassettes --port 4010

# 2) reproducir (offline, determinista)
node scripts/uitest/fake-provider.mjs --replay --dir tests/cassettes --port 4010

# 3) mientras el prompt todavía cambia: ignorar el hash, mantener mustContain
node scripts/uitest/fake-provider.mjs --replay --lenient --dir tests/cassettes
```

- Cada cassette guarda `{ request: {model, messagesHash, chars, mustContain}, response: {chunks} }`.
- En replay, si el hash no coincide responde **409 con el diff** (“cambió el
  request”): así una regresión de system prompt no pasa en silencio.
- La API key no se graba nunca (el request se guarda sin headers).
- Refresh: borrá el cassette y volvé a grabar. No hay overwrite silencioso.
