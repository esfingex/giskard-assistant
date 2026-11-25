/**
 * Giskard Assistant — Webview: picker de modelos
 * Wave 061: extraído de chatTabs.js.
 */

function renderPopoverLists() {
    if (!popoverModelList) return;
    const q = (popoverSearchInput ? popoverSearchInput.value : '').toLowerCase().trim();

    // Regla del picker: SOLO los modelos habilitados desde el sidebar
    const cleanedEnabled = _enabledModelsCache.map(cleanModelName).filter(Boolean);
    const filteredModels = cleanedEnabled.filter((m) => m.toLowerCase().includes(q));

    if (filteredModels.length === 0) {
        popoverModelList.innerHTML =
            '<div style="font-size:11px;color:#f87171;padding:8px 6px;text-align:center;">⚠️ No hay modelos habilitados.<br><span style="opacity:0.8;font-size:10px;">Escoge modelos en la barra lateral 👈 (clic para habilitar) o activa una conexión.</span></div>';
    } else {
        popoverModelList.innerHTML = filteredModels
            .map((m) => {
                const isSel = m === currentActiveModel;
                const selClass = isSel ? 'selected' : '';
                const checkMark = isSel ? '✓ ' : '';
                const provLabel = providerLabelFor(m);
                const badgeText = provLabel || (isSel ? 'Activo' : 'Habilitado');
                const badgeStyle = isSel
                    ? 'background:rgba(56,189,248,0.25);color:#38bdf8;font-weight:bold;'
                    : 'background:rgba(34,197,94,0.18);color:#4ade80;font-weight:bold;';

                return `<div class="popover-model-item ${selClass}" data-model="${escapeHtml(m)}">
                <span>${checkMark}${escapeHtml(m)}</span>
                <span class="popover-model-badge" style="${badgeStyle}">${badgeText}</span>
            </div>`;
            })
            .join('');
    }

    if (popoverOtherList) {
        popoverOtherList.innerHTML = '';
    }

    const items = popoverModelList.querySelectorAll('.popover-model-item');
    items.forEach((el) => {
        el.addEventListener('click', function (e) {
            e.stopPropagation();
            const selected = el.getAttribute('data-model');
            if (selected) {
                // Wave 039: con historial aislado por modelo, cambiar de IA en
                // una pestaña con conversación = contexto nuevo. Se avisa con
                // opciones: cambiar aquí (limpia), pestaña nueva o cancelar.
                const curTabCheck = _subTabs.find((t) => t.id === _activeTabId);
                const tabHasThread =
                    curTabCheck &&
                    ((curTabCheck.rawText && curTabCheck.rawText.trim()) ||
                        (curTabCheck.messagesHtml && curTabCheck.messagesHtml.trim()));
                if (_isolateHistory && selected !== currentActiveModel && tabHasThread) {
                    showModelSwitchCard(selected, function (decision) {
                        if (decision === 'here') {
                            applyModelSwitch(selected);
                        } else if (decision === 'newtab') {
                            vscode.postMessage({ type: 'createNewChatTab' });
                            renderPopoverLists(); // snap back del picker
                        } else {
                            renderPopoverLists(); // cancelado: el picker vuelve
                        }
                    });
                    if (modelPopoverCard) {
                        modelPopoverCard.classList.remove('open');
                    }
                    return;
                }
                applyModelSwitch(selected);
            }
        });
    });
}
