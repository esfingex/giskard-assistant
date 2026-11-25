/**
 * Giskard Assistant — Webview: tuerca de permisos del agente (wave 065)
 *
 * Lee/escribe toolPermissions, workspaceSandbox, toolApprovalTimeout y
 * allowedWriteRoots sin salir del chat. El host valida y persiste; acá solo
 * se pinta el estado y se advierte cuando el modo es peligroso.
 */

(function () {
    const gear = document.getElementById('perm-settings-btn');
    const panel = document.getElementById('perm-panel');
    const toolMode = document.getElementById('perm-tool-mode');
    const sandbox = document.getElementById('perm-sandbox');
    const timeout = document.getElementById('perm-timeout');
    const roots = document.getElementById('perm-roots');
    const warning = document.getElementById('perm-warning');
    const status = document.getElementById('perm-status');
    const saveBtn = document.getElementById('perm-save');
    const closeBtn = document.getElementById('perm-close');
    const trustWarning = document.getElementById('perm-trust-warning');
    const trustRow = document.getElementById('perm-trust-row');
    const trustBtn = document.getElementById('perm-trust');
    // Wave 078: sin Workspace Trust nada se escribe; se avisa en la tuerca.
    let _permTrusted = true;
    if (!gear || !panel) return;

    function rootsList() {
        return String(roots.value || '')
            .split(/[\n,]+/)
            .map((p) => p.trim())
            .filter(Boolean);
    }

    function paintWarning() {
        if (trustWarning) trustWarning.hidden = _permTrusted;
        if (trustRow) trustRow.hidden = _permTrusted;
        const messages = [];
        if (toolMode.value === 'auto') {
            messages.push('⚠️ Automático: no se pedirá aprobación para escribir ni ejecutar.');
        }
        if (!sandbox.checked) {
            messages.push('⚠️ Sandbox desactivado: el agente puede tocar cualquier ruta no sensible.');
        }
        const list = rootsList();
        if (list.length > 0) {
            messages.push('Raíces extra: ' + list.length + ' (se validan con realpath al guardar).');
        }
        if (messages.length === 0) {
            messages.push('✓ Modo seguro: tarjeta de aprobación y solo dentro del workspace.');
        }
        warning.textContent = messages.join(' ');
    }

    function applyPermissionSettings(message) {
        toolMode.value = message.toolPermissions === 'auto' ? 'auto' : 'ask';
        sandbox.checked = Boolean(message.workspaceSandbox);
        timeout.value = Number(message.toolApprovalTimeout) || 0;
        roots.value = (Array.isArray(message.allowedWriteRoots) ? message.allowedWriteRoots : []).join('\n');
        _permTrusted = message.trusted !== false;
        // chatState.js define estos globales; sincronizarlos evita esperar refresh.
        if (typeof _toolPermissionMode !== 'undefined') {
            _toolPermissionMode = toolMode.value === 'auto' ? 'auto' : 'ask';
        }
        if (typeof _toolApprovalTimeout !== 'undefined') {
            _toolApprovalTimeout = Number(message.toolApprovalTimeout) || 0;
        }
        if (saveBtn) saveBtn.disabled = false;
        paintWarning();

        if (message.saved) {
            if (status) {
                status.className = 'perm-status';
                status.textContent = '✓ Guardado';
            }
            if (typeof appendSystemMessage === 'function') {
                appendSystemMessage(
                    '✅ Permisos guardados — tools: <b>' +
                        (message.toolPermissions === 'auto' ? 'automático' : 'preguntar') +
                        '</b> · sandbox: <b>' +
                        (message.workspaceSandbox ? 'on' : 'off') +
                        '</b> · timeout: <b>' +
                        (Number(message.toolApprovalTimeout) || 0) +
                        's</b> · raíces extra: <b>' +
                        (Array.isArray(message.allowedWriteRoots) ? message.allowedWriteRoots.length : 0) +
                        '</b>',
                    '⚙️'
                );
            }
            // El operador pidió confirmación visible: dejarlo leer un instante y cerrar.
            setTimeout(() => {
                panel.classList.remove('open');
                if (status) status.textContent = '';
            }, 700);
        } else if (status) {
            status.className = 'perm-status';
            status.textContent = '';
        }
    }

    function applyPermissionError(message) {
        if (!status) return;
        status.className = 'perm-status error';
        status.textContent = '❌ ' + (message.error || 'No se pudieron guardar los permisos.');
        if (saveBtn) saveBtn.disabled = false;
        panel.classList.add('open');
    }

    function save() {
        if (saveBtn) saveBtn.disabled = true;
        if (status) {
            status.className = 'perm-status';
            status.textContent = 'Guardando…';
        }
        vscode.postMessage({
            type: 'savePermissionSettings',
            toolPermissions: toolMode.value === 'auto' ? 'auto' : 'ask',
            workspaceSandbox: Boolean(sandbox.checked),
            toolApprovalTimeout: Number(timeout.value) || 0,
            allowedWriteRoots: rootsList()
        });
    }

    gear.addEventListener('click', () => {
        const open = panel.classList.toggle('open');
        if (open) {
            vscode.postMessage({ type: 'getPermissionSettings' });
        }
    });
    if (closeBtn) closeBtn.addEventListener('click', () => panel.classList.remove('open'));
    if (saveBtn) saveBtn.addEventListener('click', save);
    if (trustBtn)
        trustBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'requestWorkspaceTrust' });
        });
    toolMode.addEventListener('change', paintWarning);
    sandbox.addEventListener('change', paintWarning);
    roots.addEventListener('input', paintWarning);
    timeout.addEventListener('input', paintWarning);

    document.addEventListener('click', (event) => {
        if (!panel.classList.contains('open')) return;
        if (panel.contains(event.target) || gear.contains(event.target)) return;
        panel.classList.remove('open');
    });

    window.applyPermissionSettings = applyPermissionSettings;
    window.applyPermissionError = applyPermissionError;
    // Estado inicial: el host responde con permissionSettings.
    vscode.postMessage({ type: 'getPermissionSettings' });
})();
