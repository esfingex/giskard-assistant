/**
 * Giskard Assistant VSCode Extension — Module: Chat Utilities & Markdown Formatting
 * Copyright (C) 2025-2026 Giskard Project
 */

const vscode = acquireVsCodeApi();

function escapeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Estimacion de tokens sin tokenizer — espejo exacto de
 * src/core/contextWindow.ts para que el presupuesto del webview y el recorte
 * del host midan lo mismo. Solo se usa para presupuestar, no para facturar.
 */
function estimateTokens(text) {
    if (!text) return 0;
    let nonAscii = 0;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) > 127) nonAscii++;
    }
    return Math.max(1, Math.ceil((text.length + nonAscii * 0.5) / 3.2));
}

/** Recorta texto a maxTokens estimados conservando el inicio (misma semantica que el host). */
function sliceTextByTokens(text, maxTokens) {
    if (!text || maxTokens <= 0) return '';
    if (estimateTokens(text) <= maxTokens) return text;
    let low = 0;
    let high = text.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (estimateTokens(text.slice(0, mid)) <= maxTokens) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    return text.slice(0, low);
}

let _lastUserPrompt = ''; // saved to allow re-injection after file reads
// Wave 070: un flush de tools que llegó mientras la pestaña generaba se
// difiere; streamComplete lo re-dispara cuando isGenerating=false.
let _toolBatchDeferred = false;
// Wave 072: tools ya ejecutadas en este turno. Un modelo que repite la misma
// llamada (mismos argumentos) quemaba las 24 rondas sin avanzar.
let _turnToolCalls = [];
// Wave 088: servidores MCP activos (para rutear tool calls que no son nuestras).
let _mcpServersCache = [];
// Wave 089: las tools de un mismo batch se ejecutan EN ORDEN. Antes se
// disparaban en paralelo y `pip` corría antes de que existiera el venv.
let _toolCallQueue = [];
let _toolSeqBusy = false;
let _toolSeqTimer = null;

/** Clave estable de una tool call: acción + argumentos relevantes. */
/**
 * Wave 079: separa "python stats.py --flag" en comando + args. Espejo de
 * splitCommandLine() en src/core/localExec.ts (hay un test que compara ambos).
 * El modelo suele mandar el comando entero en `command`.
 */
function splitCommandLine(input) {
    var text = String(input || '').trim();
    if (!text) return { command: '', args: [] };
    var out = [];
    var current = '';
    var quote = null;
    for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (/\s/.test(ch)) {
            if (current) {
                out.push(current);
                current = '';
            }
            continue;
        }
        current += ch;
    }
    if (current) out.push(current);
    return { command: out[0] || '', args: out.slice(1) };
}

function turnToolCallKey(action, call) {
    const c = call || {};
    // Wave 082: faltaba `command` — TODOS los exec compartían la misma clave
    // ("exec||||"), así que tras dos comandos cualquiera nuevo se bloqueaba
    // como "repetido" y el modelo entraba en un bucle de reintentos.
    return [
        action,
        String(c.path || ''),
        String(c.startLine === undefined ? '' : c.startLine),
        String(c.endLine === undefined ? '' : c.endLine),
        String(c.command || ''),
        String(c.query || ''),
        String(c.pattern || ''),
        action === 'write_file' || action === 'edit_file' ? String(c.content || '') : '',
        action === 'edit_file' ? String(c.oldText || '') + '\u0000' + String(c.newText || '') : ''
    ].join('|');
}
let _toolCallDepth = 0; // anti-loop: limit re-injection to 1 level
let _pendingApproval = false;

function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === 'cyan_accent') {
        root.style.setProperty('--user-font-color', '#e0f2fe');
        root.style.setProperty('--user-header-color', '#38bdf8');
        root.style.setProperty('--user-header-border', 'rgba(56, 189, 248, 0.25)');
    } else {
        root.style.setProperty('--user-font-color', '#f8fafc');
        root.style.setProperty('--user-header-color', '#ffffff');
        root.style.setProperty('--user-header-border', 'rgba(255, 255, 255, 0.15)');
    }
    try {
        localStorage.setItem('giskard_theme', theme);
    } catch {}
}

/** Real source/editor file extensions — avoids mistaking versions (v1.0.0) or package names for paths */
const SOURCE_FILE_EXT_RE =
    /\.(ts|tsx|js|jsx|json|py|rs|md|mdx|html|css|scss|sass|less|c|cpp|cc|h|hpp|go|yaml|yml|toml|sh|bash|zsh|fish|sql|vue|svelte|astro|java|kt|kts|rb|php|env|ini|cfg|conf|xml|svg|txt|lock|gradle|properties|nix|tf|proto|mjs|cjs|mts|cts)$/i;

/** Wave 044: auditoría persistente — el host lo escribe en el canal "Giskard Assistant". */
function postDiag(detail, event) {
    try {
        vscode.postMessage({
            type: 'diagEvent',
            event: event === 'error' ? 'error' : 'info',
            detail: String(detail || '').slice(0, 260)
        });
    } catch (err) {
        /* la auditoría no debe romper el flujo del chat */
    }
}

function isLikelyFilePath(candidate) {
    if (!candidate || candidate.length < 4 || candidate.indexOf(' ') !== -1) return false;
    if (/^v?\d+(\.\d+)+$/.test(candidate)) return false; // v1.0.0 / 1.2.3
    return SOURCE_FILE_EXT_RE.test(candidate);
}

function extractFilePathFromCode(codeText) {
    if (!codeText) return null;
    // Wave 039: SOLO una declaración explícita dentro del bloque (comentario
    // de ruta en las primeras líneas). La heurística de "texto previo que
    // menciona un archivo" hacía aplicables bloques de puros análisis
    // (el botón 'Aplicar bloque' aparecía bajo un informe sin cambios).
    const lines = codeText.split('\n').slice(0, 4);
    for (const line of lines) {
        const match = line.match(
            /(?:\/\/|#|\/\*|<!--)\s*(?:file\s*:\s*|filepath\s*:\s*)?([a-zA-Z0-9_\-\.\/]+)/
        );
        if (match && match[1] && isLikelyFilePath(match[1])) return match[1];
    }
    return null;
}

function attachFileClickHandlers(container) {
    if (!container) return;
    const codeEls = container.querySelectorAll('code');
    codeEls.forEach((el) => {
        if (el.parentNode && el.parentNode.tagName && el.parentNode.tagName.toLowerCase() === 'pre') return;
        const text = el.innerText ? el.innerText.trim() : '';
        const isFilePath =
            /^(\.|\/|[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(ts|js|json|py|rs|md|html|css|tsx|jsx|c|cpp|h|go|yaml|yml|toml|sh)$/i.test(
                text
            );

        if (isFilePath) {
            el.classList.add('file-link');
            el.title = `📄 Clic para abrir ${text} en VSCode`;
            el.style.cssText =
                'color: #38bdf8; cursor: pointer; text-decoration: underline; background: rgba(56, 189, 248, 0.12); padding: 2px 6px; border-radius: 4px; font-weight: bold; display: inline-flex; align-items: center; gap: 3px;';
            el.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ type: 'openFile', relativePath: text });
            };
        }
    });
}

/**
 * Resaltado real post-render. marked v15 ignora la opción `highlight`, así
 * que highlight.js se aplica sobre los nodos ya insertados en el DOM.
 */
function applySyntaxHighlighting(container) {
    if (!container || typeof hljs === 'undefined' || typeof hljs.highlightElement !== 'function') return;
    container.querySelectorAll('pre code').forEach((el) => {
        if (el.getAttribute('data-highlighted') === 'yes') return;
        try {
            hljs.highlightElement(el);
        } catch (e) {
            /* lenguaje desconocido: dejar el texto plano */
        }
    });
}

function attachCodeBlockActions(container) {
    if (!container) return;
    // El contenedor global no debe llevar la barra de "aplicar": cada
    // respuesta del bot gestiona su propio bloque aplicable.
    if (container.id === 'messages') {
        container.querySelectorAll('.apply-last-code-bar').forEach(function (bar) {
            bar.remove();
        });
        applySyntaxHighlighting(container);
        container.querySelectorAll('.msg.bot').forEach(function (msg) {
            attachCodeBlockActions(msg);
        });
        return;
    }
    applySyntaxHighlighting(container);
    const existingBar = container.querySelector('.apply-last-code-bar');
    if (existingBar) existingBar.remove();
    const pres = container.querySelectorAll('pre');
    let lastApplicable = null;

    pres.forEach((pre) => {
        // El razonamiento (<think>) suele incluir ejemplos de código: no son
        // propuestas aplicables ni deben ofrecer "aplicar".
        if (pre.closest && pre.closest('.think-content')) {
            pre.style.display = 'block';
            return;
        }
        if (pre.parentNode && pre.parentNode.classList && pre.parentNode.classList.contains('code-box'))
            return;

        const codeEl = pre.querySelector('code');
        const codeText = codeEl ? codeEl.innerText : pre.innerText;

        if (!codeText || !codeText.trim()) {
            pre.style.display = 'none';
            return;
        }
        pre.style.display = 'block';

        const detectedPath = extractFilePathFromCode(codeText);
        const langClass = (codeEl ? codeEl.className : '').toLowerCase();
        const isShellCommand =
            /language-(bash|sh|zsh|shell|console|powershell|cmd)\b/.test(langClass) ||
            (!detectedPath &&
                /^(?:sudo\s+|npm\s+|cargo\s+|git\s+|cd\s+|ls\s+|pip\s+|python\s+|code\s+|docker\s+|npx\s+)/i.test(
                    codeText.trim()
                ));

        // Solo un bloque con ruta declarada es aplicable de forma directa:
        // un análisis sin destino concreto no debe ofrecer "aplicar".
        if (detectedPath && !isShellCommand) {
            lastApplicable = { text: codeText, path: detectedPath };
        }

        const details = document.createElement('details');
        details.className = 'code-box';
        details.open = true;

        const summary = document.createElement('summary');
        summary.className = 'code-toolbar';

        const langLabel = document.createElement('span');
        langLabel.className = isShellCommand ? 'code-lang code-lang-shell' : 'code-lang';
        langLabel.textContent = detectedPath ? `▶ ${detectedPath}` : isShellCommand ? '▶ Shell' : '▶ Código';

        const btnGroup = document.createElement('div');
        btnGroup.className = 'code-toolbar-actions';

        const copyBtn = document.createElement('button');
        copyBtn.className = 'giskard-btn giskard-btn-secondary giskard-code-btn';
        copyBtn.textContent = 'Copiar';
        copyBtn.title = 'Copiar código';
        copyBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(codeText).catch(function () {});
                }
            } catch (err) {}
            vscode.postMessage({ type: 'copyToClipboard', text: codeText });
            copyBtn.textContent = 'Copiado';
            setTimeout(() => {
                copyBtn.textContent = 'Copiar';
            }, 1500);
        };
        btnGroup.appendChild(copyBtn);

        if (isShellCommand) {
            const runBtn = document.createElement('button');
            runBtn.className = 'giskard-btn giskard-btn-secondary giskard-code-btn';
            runBtn.textContent = 'Ejecutar';
            runBtn.title = 'Ejecutar en la terminal';
            runBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({
                    type: 'toolExec',
                    command: codeText.trim(),
                    args: [],
                    id: Date.now(),
                    approved: false
                });
            };
            btnGroup.appendChild(runBtn);
        } else {
            const diffBtn = document.createElement('button');
            diffBtn.className = 'giskard-btn giskard-btn-primary giskard-code-btn';
            diffBtn.textContent = 'Aplicar';
            diffBtn.title = detectedPath
                ? `Abrir y aplicar cambios en ${detectedPath}`
                : 'Elegir archivo y aplicar cambios';
            diffBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (detectedPath) {
                    vscode.postMessage({ type: 'openDiff', code: codeText, filePath: detectedPath });
                } else {
                    const inp = document.createElement('input');
                    inp.type = 'text';
                    inp.placeholder = 'ruta/al/archivo.ts';
                    inp.className = 'giskard-path-input';
                    const okBtn = document.createElement('button');
                    okBtn.className = 'giskard-btn giskard-btn-primary giskard-code-btn';
                    okBtn.textContent = 'Aplicar';
                    okBtn.onclick = (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (inp.value.trim()) {
                            vscode.postMessage({
                                type: 'openDiff',
                                code: codeText,
                                filePath: inp.value.trim()
                            });
                        }
                    };
                    inp.addEventListener('keydown', (ev) => {
                        if (ev.key === 'Enter') okBtn.click();
                    });
                    btnGroup.innerHTML = '';
                    btnGroup.appendChild(inp);
                    btnGroup.appendChild(okBtn);
                    inp.focus();
                }
            };
            btnGroup.appendChild(diffBtn);
        }

        if (detectedPath) {
            const openBtn = document.createElement('button');
            openBtn.className = 'giskard-btn giskard-btn-quiet giskard-code-btn';
            openBtn.textContent = 'Abrir';
            openBtn.title = `Abrir ${detectedPath}`;
            openBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ type: 'openFile', relativePath: detectedPath });
            };
            btnGroup.appendChild(openBtn);
        }

        summary.appendChild(langLabel);
        summary.appendChild(btnGroup);

        pre.style.marginTop = '0';
        pre.style.borderTopLeftRadius = '0';
        pre.style.borderTopRightRadius = '0';
        pre.style.maxHeight = '320px';
        pre.style.overflowY = 'auto';
        pre.style.overflowX = 'auto';

        pre.parentNode.insertBefore(details, pre);
        details.appendChild(summary);
        details.appendChild(pre);
    });

    if (lastApplicable) {
        const applyBar = document.createElement('div');
        applyBar.className = 'apply-last-code-bar';

        const applyBtn = document.createElement('button');
        applyBtn.className = 'giskard-btn giskard-btn-primary';
        applyBtn.textContent = 'Aplicar bloque';
        applyBtn.title = `Aplicar el último bloque de ${lastApplicable.path}`;
        applyBtn.onclick = () => {
            vscode.postMessage({
                type: 'openDiff',
                code: lastApplicable.text,
                filePath: lastApplicable.path
            });
        };

        const hint = document.createElement('span');
        hint.className = 'apply-last-code-hint';
        hint.textContent = lastApplicable.path;

        applyBar.appendChild(applyBtn);
        applyBar.appendChild(hint);
        container.appendChild(applyBar);
    }
}
