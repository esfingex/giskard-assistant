/**
 * Giskard Assistant VSCode Extension — Célula webview: chequeo del proyecto
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 100: la tool `check` corre el chequeo nativo del proyecto (node --check,
 * tsc, cargo check, go vet, python ast…) y devuelve la salida REAL al modelo.
 * Si falla, el error se re-inyecta como feedback: el modelo relee, corrige y
 * vuelve a chequear. Sin esto el agente "entregaba y se iba".
 *
 * También implementa `autoCheckAfterWrite` (setting, default off): después de
 * una escritura exitosa se corre el chequeo sin que el modelo lo pida.
 */

/**
 * Wave 104: links `archivo:línea:col` de los diagnósticos del editor. Al
 * hacer clic, el host abre el archivo en esa posición (postMessage).
 */
function diagLinksHtml(items) {
    return (items || [])
        .slice(0, 5)
        .map(function (d) {
            const label =
                escapeHtml(d.file) + ':' + d.line + ':' + d.column + ' — ' + escapeHtml(d.message || '');
            return (
                '<div><a href="#" class="diag-link" data-diag-path="' +
                escapeHtml(d.file) +
                '" data-diag-line="' +
                d.line +
                '" data-diag-col="' +
                d.column +
                '">' +
                label +
                '</a></div>'
            );
        })
        .join('');
}

function wireDiagnosticLinks(div) {
    if (!div || typeof div.querySelectorAll !== 'function') return;
    const links = div.querySelectorAll('a.diag-link');
    for (let i = 0; i < links.length; i++) {
        links[i].addEventListener('click', function (ev) {
            ev.preventDefault();
            vscode.postMessage({
                type: 'openDiagnostic',
                path: this.getAttribute('data-diag-path'),
                line: Number(this.getAttribute('data-diag-line')) || 1,
                column: Number(this.getAttribute('data-diag-col')) || 1
            });
        });
    }
}

/** El modelo pidió `check`: se ejecuta host-side (comando fijo detectado). */
function executeCheckCall(call) {
    const target = call && call.path ? String(call.path) : '';
    appendActivityPill('Chequeando <code>' + escapeHtml(target || 'el proyecto') + '</code>...', '🧪');
    vscode.postMessage({ type: 'toolCheck', path: target || undefined, id: Date.now() });
}

/**
 * Resultado del chequeo: tarjeta compacta + feedback al modelo. El feedback
 * lleva la salida recortada por el host (40 líneas) para que pueda corregir.
 */
function handleToolCheckResult(message) {
    const label = message.label || 'check';
    const target = message.targetPath ? ' <code>' + escapeHtml(message.targetPath) + '</code>' : '';
    if (message.ok) {
        appendActivityPill('🧪 <b>' + escapeHtml(label) + '</b>' + target + ' — OK', '✅');
        queueToolFeedback(
            'check ' + label,
            'OK: el chequeo pasó (' + label + ').\nSalida:\n' + String(message.output || '(sin salida)')
        );
        return;
    }
    const detail = String(message.error || message.output || 'falló');
    const links = diagLinksHtml(message.diagnostics);
    const pill = appendActivityPill(
        '🧪 <b>' +
            escapeHtml(label) +
            '</b>' +
            target +
            ' — FALLÓ:<br><pre style="font-size:9px;margin:4px 0;max-height:120px;overflow:auto;">' +
            escapeHtml(detail) +
            '</pre>' +
            links,
        '⛔'
    );
    wireDiagnosticLinks(pill);
    queueToolFeedback(
        'check ' + label,
        'ERROR: el chequeo falló (' +
            label +
            ').\nSalida real:\n' +
            detail +
            '\n\nCorregí el código (edit_file) y volvé a llamar a check antes de decir que terminaste.'
    );
}

/**
 * Auto-chequeo tras una escritura exitosa (setting autoCheckAfterWrite).
 * Best-effort: si no hay chequeo detectado, el host lo dice y no se rompe nada.
 */
function maybeAutoCheckAfterWrite(message) {
    if (typeof _autoCheckAfterWrite === 'undefined' || !_autoCheckAfterWrite) return;
    if (!message || !message.success || message.diffOpened) return;
    const path = String(message.path || '');
    if (!path) return;
    appendActivityPill('Auto-chequeo tras escribir <code>' + escapeHtml(path) + '</code>...', '🧪');
    vscode.postMessage({ type: 'toolCheck', path: path, id: Date.now() });
}
