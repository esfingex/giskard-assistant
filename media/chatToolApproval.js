/**
 * Giskard Assistant VSCode Extension — Célula webview: tarjeta de aprobación
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 113: extraída de chatTools.js (gate de 500 líneas). Scope global
 * compartido (patrón wave 7b) — carga DESPUÉS de chatUtils.js.
 */

function showToolApprovalCard(title, detail, onApprove, onDeny, auditLabel) {
    const messagesDiv = document.getElementById('messages');
    if (!messagesDiv) {
        if (onDeny) onDeny();
        return;
    }
    // Wave 044: el ciclo completo de la tarjeta queda en el log persistente.
    postDiag('tarjeta de aprobación mostrada: ' + (auditLabel || title));
    let decided = false;
    let timedOut = false;
    const finish = (approve) => {
        if (decided) return;
        decided = true;
        _pendingApproval = false;
        div.remove();
        postDiag(
            timedOut
                ? 'tarjeta auto-descartada por timeout: ' + (auditLabel || title)
                : approve
                  ? 'APROBADA: ' + (auditLabel || title)
                  : 'descartada a mano: ' + (auditLabel || title),
            timedOut ? 'error' : 'info'
        );
        if (approve) {
            onApprove();
        } else if (onDeny) {
            onDeny();
        }
    };
    // Wave 043 (decisión del operador): sin límite por defecto — la tarjeta
    // espera hasta que decidas. Si el operador configuró
    // toolApprovalTimeout > 0, ahí sí hay auto-descarte con aviso visible.
    const timeoutSec = typeof _toolApprovalTimeout === 'number' ? _toolApprovalTimeout : 0;
    const timeoutHint =
        timeoutSec > 0
            ? `⏱ La petición se descarta en ${timeoutSec} segundos si no respondes.`
            : '⏳ Esperando tu decisión (sin límite de tiempo — Descartar cancela).';
    const div = document.createElement('div');
    div.className = 'msg bot system-tool-msg giskard-card';
    div.innerHTML =
        '<div class="giskard-card-title">Aprobación requerida</div>' +
        '<div class="giskard-card-body"><b>' +
        title +
        '</b><br>' +
        detail +
        '<div style="opacity:0.75;margin-top:4px;">' +
        timeoutHint +
        '</div>' +
        '</div>';
    const btnApprove = document.createElement('button');
    btnApprove.className = 'giskard-btn giskard-btn-primary';
    btnApprove.textContent = 'Aprobar';
    const btnDeny = document.createElement('button');
    btnDeny.className = 'giskard-btn giskard-btn-secondary';
    btnDeny.textContent = 'Descartar';
    btnApprove.onclick = () => finish(true);
    btnDeny.onclick = () => finish(false);
    const actions = document.createElement('div');
    actions.className = 'giskard-btn-row';
    actions.appendChild(btnApprove);
    actions.appendChild(btnDeny);
    div.appendChild(actions);
    messagesDiv.appendChild(div);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    _pendingApproval = true;
    if (timeoutSec > 0) {
        setTimeout(() => {
            if (!decided) {
                timedOut = true;
                finish(false);
            }
        }, timeoutSec * 1000);
    }
}
