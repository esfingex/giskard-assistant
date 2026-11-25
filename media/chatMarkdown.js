/**
 * Giskard Assistant VSCode Extension — Célula webview: Pipeline Markdown
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraída de chatUtils.js (wave E): alertas GitHub, tags de thinking,
 * preprocesado y render markdown. Scope global compartido (patrón wave 7b) —
 * carga DESPUÉS de chatUtils.js (usa escapeHtml).
 */

const ALERT_LABELS = {
    NOTE: 'Note',
    TIP: 'Tip',
    IMPORTANT: 'Important',
    WARNING: 'Warning',
    CAUTION: 'Caution'
};
const ALERT_ICONS = {
    NOTE: 'ℹ️',
    TIP: '💡',
    IMPORTANT: '💜',
    WARNING: '⚠️',
    CAUTION: '🚨'
};

/**
 * Convierte alertas GitHub (> [!NOTE] ... > lineas ...) en divs markdown-alert.
 * Captura el bloque completo de lineas "<" contiguas y ESCAPA el contenido
 * (escapeHtml) antes de inyectarlo: marcado inline (**bold**, `code`) se
 * preserva, HTML crudo queda como texto literal.
 */
function convertAlerts(text) {
    if (!text) return '';
    const lines = text.split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (m) {
            const type = m[1].toUpperCase();
            const cls = 'markdown-alert-' + type.toLowerCase();
            const body = [m[2]];
            // Lineas de continuacion: "> ..." contiguas (formato GitHub real)
            while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) {
                i++;
                body.push(lines[i].replace(/^\s*>\s?/, ''));
            }
            const icon = ALERT_ICONS[type] || '';
            const label = ALERT_LABELS[type] || 'Note';
            out.push(
                '<div class="markdown-alert ' +
                    cls +
                    '"><div class="markdown-alert-title">' +
                    icon +
                    ' ' +
                    label +
                    '</div>' +
                    escapeHtml(body.join('\n')) +
                    '</div>'
            );
        } else {
            out.push(lines[i]);
        }
    }
    return out.join('\n');
}

/**
 * Normaliza variantes de tags de razonamiento (<thinking>, <thought>, y sus
 * formas escapadas) a <think>/</think>, SIN tocar bloques de codigo (fences
 * ``` e inline `). La extraccion del think-box vive en chatView.js.
 */
function normalizeThinkingTags(text) {
    if (!text) return '';
    const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
    return parts
        .map((part) => {
            if (!part) return part;
            if (part.startsWith('```') || part.startsWith('`')) return part; // codigo: no tocar
            return part
                .replace(/&lt;think&gt;/g, '<think>')
                .replace(/&lt;\/think&gt;/g, '</think>')
                .replace(/&lt;thinking&gt;/g, '<think>')
                .replace(/&lt;\/thinking&gt;/g, '</think>')
                .replace(/&lt;thought&gt;/g, '<think>')
                .replace(/&lt;\/thought&gt;/g, '</think>')
                .replace(/<thinking>/g, '<think>')
                .replace(/<\/thinking>/g, '</think>')
                .replace(/<thought>/g, '<think>')
                .replace(/<\/thought>/g, '</think>');
        })
        .join('');
}

/**
 * Wave 015: separa el razonamiento (<think>...</think>) del texto visible.
 * Respeta fences ``` e inline ` para no tratar ejemplos de codigo como
 * razonamiento. Un bloque <think> sin cerrar (streaming en curso) se trata
 * como razonamiento hasta el final del texto.
 * @returns {{thinking: string, answer: string}}
 */
function splitThinkingBlocks(text) {
    const src = normalizeThinkingTags(text || '');
    let thinking = '';
    let answer = '';
    let inThink = false;
    let hasThinking = false;
    let i = 0;
    while (i < src.length) {
        if (src.startsWith('```', i)) {
            const end = src.indexOf('```', i + 3);
            const chunk = end === -1 ? src.slice(i) : src.slice(i, end + 3);
            if (inThink) thinking += chunk;
            else answer += chunk;
            i += chunk.length;
            continue;
        }
        if (src[i] === '`') {
            const nl = src.indexOf('\n', i);
            const limit = nl === -1 ? src.length : nl;
            const close = src.indexOf('`', i + 1);
            if (close !== -1 && close < limit) {
                const chunk = src.slice(i, close + 1);
                if (inThink) thinking += chunk;
                else answer += chunk;
                i = close + 1;
                continue;
            }
        }
        if (!inThink && /^<think>/i.test(src.slice(i, i + 7))) {
            inThink = true;
            hasThinking = true;
            i += 7;
            continue;
        }
        if (inThink && /^<\/think>/i.test(src.slice(i, i + 8))) {
            inThink = false;
            i += 8;
            continue;
        }
        if (inThink) thinking += src[i];
        else answer += src[i];
        i++;
    }
    return { thinking: thinking.trim(), answer: answer.trim(), hasThinking: hasThinking };
}

/** Wave 015: solo la respuesta visible (sin razonamiento) — historial/copiar. */
function stripThinking(text) {
    return splitThinkingBlocks(text).answer;
}

function preprocessMarkdown(text) {
    if (!text) return '';

    // 1. Ensure space/newline before triple backticks if glued to text (e.g. "mejora:```typescript")
    let fixedText = text.replace(/([^\n`])```/g, '$1\n```');

    // 2. Auto-fix un-backticked code patterns like "typescript// relative/path..."
    fixedText = fixedText.replace(
        /([a-zA-Z0-9_-]+)\s*(\/\/\s*[a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)\s*(import|export|const|let|var|class|function|type|interface)/g,
        '\n```$1\n$2\n$3'
    );

    const parts = fixedText.split(/(```[\s\S]*?```)/g);
    return parts
        .map((part) => {
            if (part.startsWith('```')) {
                let codeContent = part;
                // 3. Split concatenated statements without newlines (e.g. ";import", ";export", ";const")
                codeContent = codeContent
                    .replace(/(```[a-zA-Z0-9_-]+)(\/\/|\/\*)/i, '$1\n$2')
                    .replace(/;import\b/g, ';\nimport')
                    .replace(/;export\b/g, ';\nexport')
                    .replace(/;const\b/g, ';\nconst')
                    .replace(/;let\b/g, ';\nlet')
                    .replace(/;var\b/g, ';\nvar')
                    .replace(/;type\b/g, ';\ntype')
                    .replace(/;interface\b/g, ';\ninterface')
                    .replace(/;class\b/g, ';\nclass')
                    .replace(/;function\b/g, ';\nfunction');

                // 4. Format dense single-line code blocks
                if ((codeContent.match(/;/g) || []).length > 2 && codeContent.split('\n').length < 5) {
                    codeContent = codeContent
                        .replace(
                            /;\s*(import|export|const|let|var|class|function|type|interface|private|public|protected|return|if|try|catch)/g,
                            ';\n$1'
                        )
                        .replace(/;\s*/g, ';\n')
                        .replace(/\{\s*/g, ' {\n')
                        .replace(/\}\s*/g, '}\n');
                }
                return codeContent;
            }

            let clean = part;
            clean = clean.replace(/([^\n])(\s*##+\s)/g, '$1\n\n$2');
            // Reglas de "dense text" (listas pegadas a mitad de línea) por línea,
            // con candados (wave 031): (1) filas de tabla intocables; (2) nunca
            // a mitad de bold/**inline** (los reportes de agentes arrastraban
            // "cap **5. Revisar**" a literal); (3) los spans de código inline
            // quedan intactos (split/reesplend).
            clean = clean
                .split('\n')
                .map(function (lineEl) {
                    if (lineEl.trimStart().startsWith('|')) return lineEl; // fila de tabla
                    return lineEl
                        .split(/(`[^`\n]*`)/g)
                        .map(function (seg) {
                            if (seg.startsWith('`') && seg.endsWith('`') && seg.length >= 2) return seg; // inline code
                            return seg
                                .replace(
                                    /([:.\wáéíóúñA-Z])(\s*)(\d+\.\s+[\*`a-zA-ZáéíóúñA-Z])/g,
                                    function (m, p, sp, it) {
                                        return p === '*' ? m : p + '\n' + it;
                                    }
                                )
                                .replace(
                                    /([^`])(\s*)(-\s+[\*`a-zA-ZáéíóúñA-Z✔✅❌💡▶])/g,
                                    function (m, p, sp, it) {
                                        return p === '*' || p === '`' ? m : p + '\n' + it;
                                    }
                                );
                        })
                        .join('');
                })
                .join('\n');

            // GitHub Markdown Alerts: bloque completo de lineas ">" contiguas, contenido escapado
            clean = convertAlerts(clean);

            if (clean.includes('├──') || clean.includes('└──')) {
                clean = clean.replace(/((?:^[ \t]*(?:├──|└──|│|\/)[^\n]*\n?)+)/gm, '\n```text\n$1```\n');
            }
            return clean;
        })
        .join('');
}

/**
 * Sanitiza el HTML generado por marked antes de inyectarlo con innerHTML.
 * CSP ya bloquea scripts, pero un `<img onerror>` o un enlace
 * `javascript:` siguen siendo vectores en webviews. Se eliminan etiquetas
 * activas, atributos on*, style/id y URLs peligrosas.
 */
function sanitizeRenderedHtml(html) {
    if (!html) return '';
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return html;

    const template = document.createElement('template');
    template.innerHTML = html;

    const blockedTags = new Set([
        'SCRIPT',
        'IFRAME',
        'OBJECT',
        'EMBED',
        'LINK',
        'META',
        'STYLE',
        'FORM',
        'BASE',
        'FRAME',
        'FRAMESET'
    ]);
    const allowedAttrs = new Set([
        'class',
        'href',
        'src',
        'alt',
        'title',
        'colspan',
        'rowspan',
        'align',
        'lang',
        'start',
        'open',
        'checked',
        'disabled',
        'type'
    ]);

    const nodes = template.content.querySelectorAll('*');
    for (const el of nodes) {
        const tag = el.tagName.toUpperCase();
        if (blockedTags.has(tag)) {
            el.remove();
            continue;
        }
        if (tag === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
            el.remove();
            continue;
        }

        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const value = (attr.value || '').trim();
            if (
                name.startsWith('on') ||
                name === 'style' ||
                name === 'id' ||
                name === 'srcdoc' ||
                name === 'formaction'
            ) {
                el.removeAttribute(attr.name);
                continue;
            }
            if (name === 'href') {
                if (/^(javascript|vbscript|data:text\/html)/i.test(value)) {
                    el.removeAttribute(attr.name);
                } else {
                    el.setAttribute('rel', 'noopener noreferrer');
                }
                continue;
            }
            if (name === 'src') {
                const unsafeData =
                    /^data:/i.test(value) && !/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(value);
                if (/^(javascript|vbscript)/i.test(value) || unsafeData) {
                    el.removeAttribute(attr.name);
                }
                continue;
            }
            if (!allowedAttrs.has(name) && !name.startsWith('aria-')) {
                el.removeAttribute(attr.name);
            }
        }
    }

    return template.innerHTML;
}

function formatMarkdown(text) {
    if (!text) return '';

    // 1. Universal Stream Sanitizer: Close unclosed code blocks if response ended mid-stream
    let sanitized = text;
    const fenceMatches = (sanitized.match(/```/g) || []).length;
    if (fenceMatches % 2 !== 0) {
        sanitized += '\n```';
    }

    const preprocessed = preprocessMarkdown(sanitized);
    let htmlText = preprocessed;

    if (typeof marked !== 'undefined' && typeof marked.parse === 'function') {
        try {
            if (typeof marked.setOptions === 'function') {
                marked.setOptions({
                    breaks: true,
                    gfm: true
                });
            }
            htmlText = marked.parse(preprocessed);
        } catch (e) {
            console.error('Markdown error:', e);
            htmlText = escapeHtml(preprocessed);
        }
    } else {
        htmlText = escapeHtml(preprocessed);
    }
    // marked v15 ya no soporta la opción `highlight`; el resaltado real se
    // aplica sobre el DOM en attachCodeBlockActions (highlightElement).
    return sanitizeRenderedHtml(htmlText);
}
