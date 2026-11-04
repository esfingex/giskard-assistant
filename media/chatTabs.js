/**
 * Giskard Assistant VSCode Extension — Module: Model Popover, Sub-Tabs, Settings Tabs & Palette
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

if (modelPickerBtn && modelPopoverCard) {
    modelPickerBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        modelPopoverCard.classList.toggle('open');
        if (modelPopoverCard.classList.contains('open')) {
            vscode.postMessage({ type: 'getModels' });
            renderPopoverLists();
            if (popoverSearchInput) popoverSearchInput.focus();
        }
    });

    document.addEventListener('click', function (e) {
        if (modelPopoverCard && !modelPopoverCard.contains(e.target) && !modelPickerBtn.contains(e.target)) {
            modelPopoverCard.classList.remove('open');
        }
    });
}

if (popoverOtherToggle && popoverOtherList) {
    popoverOtherToggle.addEventListener('click', function () {
        popoverOtherList.classList.toggle('open');
        if (accordionArrow) {
            accordionArrow.textContent = popoverOtherList.classList.contains('open') ? '▾' : '›';
        }
    });
}

if (popoverSearchInput) {
    popoverSearchInput.addEventListener('input', function () {
        renderPopoverLists();
    });
}

/** Etiqueta de proveedor para el badge del picker: mapa de conexiones activas,
 * con heurística ligera de respaldo. Ollama primero: hf.co/, GGUF y el formato
 * local 'modelo:tag' (sin slash) NO son Qwen/GPT aunque el nombre lo parezca. */
function providerLabelFor(modelName) {
    if (_modelProviderMap[modelName]) return _modelProviderMap[modelName];
    const m = (modelName || '').toLowerCase();
    if (m.startsWith('hf.co/') || m.includes('gguf')) return 'OLLAMA';
    if (m.startsWith('local:')) return 'OLLAMA';
    if (!m.includes('/') && m.includes(':')) return 'OLLAMA';
    if (m.includes('deepseek')) return 'DEEPSEEK';
    if (m.includes('kimi') || m.includes('moonshot')) return 'KIMI';
    if (m.includes('qwen') || m.includes('dashscope')) return 'QWEN';
    if (m.includes('openrouter')) return 'OPENROUTER';
    if (m.includes('claude') || m.includes('anthropic')) return 'ANTHROPIC';
    if (m.includes('gemini')) return 'GEMINI';
    if (m.includes('gpt') || m.includes('openai')) return 'OPENAI';
    return '';
}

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

/** Wave 039: aplica el cambio de modelo (antes inline en el click del picker). */
function applyModelSwitch(selected) {
    currentActiveModel = selected;
    const curTab = _subTabs.find((t) => t.id === _activeTabId);
    if (curTab) {
        curTab.model = selected;
    }
    refreshModelProviderBadge(); // badge = proveedor del modelo elegido
    if (activeModelName) {
        activeModelName.textContent = '🤖 ' + selected;
    }
    vscode.postMessage({ type: 'modelChanged', model: selected });
    if (modelPopoverCard) {
        modelPopoverCard.classList.remove('open');
    }
    renderSubTabs();
    renderPopoverLists();
    updateTokenCounter();
}

/** Wave 039: tarjeta de decisión al cambiar de modelo con historial aislado. */
function showModelSwitchCard(newModel, decide) {
    const messagesDiv = document.getElementById('messages');
    if (!messagesDiv) {
        decide('here');
        return;
    }
    // Wave 044: la decisión de contexto también queda en el log persistente.
    postDiag(
        'tarjeta de cambio de modelo mostrada: ' + newModel + ' (aislamiento de historial activo)'
    );
    const div = document.createElement('div');
    div.className = 'msg bot system-tool-msg giskard-card';
    div.innerHTML =
        '<div class="giskard-card-title">Cambiar a <b>' +
        escapeHtml(newModel) +
        '</b></div>' +
        '<div class="giskard-card-body">El historial está <b>aislado por modelo</b>: acá arranca un ' +
        'contexto nuevo y la ventana se limpia. Si querés seguir la conversación con el modelo ' +
        'anterior, mejor abrí una pestaña nueva.' +
        // Wave 043: mismo régimen de timeout que las tarjetas de tools (0 = sin límite).
        '<div style="opacity:0.75;margin-top:4px;">' +
        (_toolApprovalTimeout > 0
            ? `⏱ La decisión se descarta en ${_toolApprovalTimeout} segundos si no respondes.`
            : '⏳ Esperando tu decisión (sin límite de tiempo).') +
        '</div></div>';

    const finish = function (decision) {
        div.remove();
        postDiag(
            decision === 'here'
                ? 'modelos: cambio confirmado — ventana limpiada (contexto nuevo: ' + newModel + ')'
                : decision === 'newtab'
                  ? 'modelos: se abrirá pestaña nueva en vez de cambiar'
                  : 'modelos: cambio cancelado por el operador',
            decision === 'cancel' || decision === 'newtab' ? 'info' : 'info'
        );
        decide(decision);
    };
    const actions = document.createElement('div');
    actions.className = 'giskard-btn-row';
    const btnHere = document.createElement('button');
    btnHere.className = 'giskard-btn giskard-btn-primary';
    btnHere.textContent = 'Cambiar aquí';
    btnHere.onclick = function () {
        // Limpiar la ventana visible: el hilo nuevo empieza vacío.
        const curTab = _subTabs.find((t) => t.id === _activeTabId);
        if (curTab) {
            curTab.messagesHtml = '';
            curTab.rawText = '';
            curTab.isGenerating = false;
        }
        if (messagesDiv) messagesDiv.innerHTML = '';
        currentBotMsgDiv = null;
        currentBotRawText = '';
        persistChatHistory();
        appendSystemMessage(
            '🧹 Contexto nuevo para <code>' + escapeHtml(newModel) + '</code> (historial aislado por modelo).',
            '🧹'
        );
        finish('here');
    };
    const btnNewTab = document.createElement('button');
    btnNewTab.className = 'giskard-btn giskard-btn-secondary';
    btnNewTab.textContent = 'Pestaña nueva';
    btnNewTab.onclick = function () {
        finish('newtab');
    };
    const btnCancel = document.createElement('button');
    btnCancel.className = 'giskard-btn giskard-btn-quiet';
    btnCancel.textContent = 'Cancelar';
    btnCancel.onclick = function () {
        finish('cancel');
    };
    actions.appendChild(btnHere);
    actions.appendChild(btnNewTab);
    actions.appendChild(btnCancel);
    div.appendChild(actions);
    messagesDiv.appendChild(div);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    // Wave 043: solo programa auto-cancelación si el operador configuró un
    // timeout; el default (0) espera indefinido.
    if (_toolApprovalTimeout > 0) {
        setTimeout(function () {
            if (div.parentNode) {
                postDiag(
                    'tarjeta de cambio de modelo auto-cancelada por timeout: ' + newModel,
                    'error'
                );
                finish('cancel');
            }
        }, _toolApprovalTimeout * 1000);
    }
}

function renderSubTabs() {
    const subTabBar = document.getElementById('sub-tab-bar');
    if (!subTabBar) return;

    subTabBar.innerHTML = _subTabs
        .map((t) => {
            const isActive = t.id === _activeTabId;
            const activeClass = isActive ? 'active' : '';
            const modelLabel = t.model ? ` [${t.model.split('/')[0]}]` : '';
            const closeBtnHtml =
                _subTabs.length > 1 ? `<span class="sub-tab-close-btn" data-close-id="${t.id}">✕</span>` : '';
            return `<div class="sub-tab-item ${activeClass}" data-tab-id="${t.id}">
            <span>💬 ${escapeHtml(t.title)}${escapeHtml(modelLabel)}</span>
            ${closeBtnHtml}
        </div>`;
        })
        .join('');

    subTabBar.querySelectorAll('.sub-tab-item').forEach((el) => {
        el.addEventListener('click', function (e) {
            const closeTarget = e.target.closest('.sub-tab-close-btn');
            if (closeTarget) {
                e.stopPropagation();
                const closeId = closeTarget.getAttribute('data-close-id');
                closeSubTab(closeId);
                return;
            }
            const tabId = el.getAttribute('data-tab-id');
            if (tabId) switchSubTab(tabId);
        });
    });
}

function saveCurrentTabState() {
    const curTab = _subTabs.find((t) => t.id === _activeTabId);
    const msgDiv = document.getElementById('messages');
    if (curTab && msgDiv) {
        curTab.messagesHtml = msgDiv.innerHTML;
        curTab.model = currentActiveModel;
        curTab.rawText = currentBotRawText;
    }
}

function switchSubTab(tabId) {
    if (tabId === _activeTabId) return;

    saveCurrentTabState();

    _activeTabId = tabId;
    const nextTab = _subTabs.find((t) => t.id === _activeTabId);
    if (!nextTab) return;

    const msgDiv = document.getElementById('messages');
    if (msgDiv) {
        msgDiv.innerHTML = nextTab.messagesHtml || '';
        if (!nextTab.isGenerating) {
            msgDiv.querySelectorAll('.msg.bot[data-streaming]').forEach(function (el) {
                el.removeAttribute('data-streaming');
            });
        }
        if (typeof attachCodeBlockActions === 'function') attachCodeBlockActions(msgDiv);
        if (typeof attachFileClickHandlers === 'function') attachFileClickHandlers(msgDiv);
    }
    currentActiveModel = nextTab.model || _enabledModelsCache[0] || '';
    // Wave 019: si el tab apunta a un modelo ya bloqueado/deshabilitado, caer
    // al primero disponible en vez de reactivar el id muerto.
    ensureActiveModelSelectable();
    currentBotRawText = nextTab.rawText || '';
    currentBotMsgDiv = msgDiv ? msgDiv.querySelector('.msg.bot[data-streaming="true"]') : null;
    // Pestaña que sigue generando en segundo plano: pintar el parcial ya
    // acumulado (el HTML guardado puede ir 50ms por detrás).
    if (nextTab.isGenerating && nextTab.rawText && currentBotMsgDiv) {
        updateBotMessageDisplay(
            currentBotMsgDiv,
            nextTab.rawText,
            nextTab.model || currentActiveModel,
            true,
            false
        );
    }

    if (activeModelName) {
        activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
    }
    refreshModelProviderBadge();

    setGenerationState(Boolean(nextTab.isGenerating));
    renderSubTabs();
    renderPopoverLists();
}

function createNewSubTab() {
    saveCurrentTabState();

    _subTabCounter++;
    const newTabId = 'tab-' + Date.now();
    const newTitle = 'Chat ' + _subTabCounter;
    const newModel = currentActiveModel || _enabledModelsCache[0] || '';

    const welcomeHtml = `<div class="msg bot">✨ Nuevo sub-chat #${_subTabCounter} iniciado. Selecciona cualquier modelo en <b>[ 🤖 Modelo ▾ ]</b> para interactuar en paralelo.</div>`;

    _subTabs.push({
        id: newTabId,
        title: newTitle,
        model: newModel,
        messagesHtml: welcomeHtml
    });

    _activeTabId = newTabId;
    const msgDiv = document.getElementById('messages');
    if (msgDiv) msgDiv.innerHTML = welcomeHtml;
    currentActiveModel = newModel;

    if (activeModelName) {
        activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
    }
    refreshModelProviderBadge();

    renderSubTabs();
    renderPopoverLists();
}

function resequenceSubTabs() {
    _subTabs.forEach((t, i) => {
        t.title = 'Chat ' + (i + 1);
    });
    _subTabCounter = _subTabs.length;
}

function closeSubTab(tabId) {
    if (_subTabs.length <= 1) return;

    const idx = _subTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    _subTabs.splice(idx, 1);

    resequenceSubTabs();

    if (_activeTabId === tabId) {
        const nextIdx = Math.max(0, idx - 1);
        _activeTabId = _subTabs[nextIdx].id;
        const nextTab = _subTabs[nextIdx];
        const msgDiv = document.getElementById('messages');
        if (msgDiv) {
            msgDiv.innerHTML = nextTab.messagesHtml || '';
            if (!nextTab.isGenerating) {
                msgDiv.querySelectorAll('.msg.bot[data-streaming]').forEach(function (el) {
                    el.removeAttribute('data-streaming');
                });
            }
            if (typeof attachCodeBlockActions === 'function') attachCodeBlockActions(msgDiv);
            if (typeof attachFileClickHandlers === 'function') attachFileClickHandlers(msgDiv);
        }
        currentActiveModel = nextTab.model || '';
        // Wave 019: mismo guard que switchSubTab.
        ensureActiveModelSelectable();
        currentBotRawText = nextTab.rawText || '';
        currentBotMsgDiv = msgDiv ? msgDiv.querySelector('.msg.bot[data-streaming="true"]') : null;
        if (nextTab.isGenerating && nextTab.rawText && currentBotMsgDiv) {
            updateBotMessageDisplay(
                currentBotMsgDiv,
                nextTab.rawText,
                nextTab.model || currentActiveModel,
                true,
                false
            );
        }
        if (activeModelName) {
            activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
        }
        refreshModelProviderBadge();
        setGenerationState(Boolean(nextTab.isGenerating));
    }

    renderSubTabs();
    renderPopoverLists();
}

// Initialize sub-tabs bar
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderSubTabs);
} else {
    renderSubTabs();
}

function switchSettingsTab(btn, targetId) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
    if (btn) btn.classList.add('active');
    const target = document.getElementById(targetId);
    if (target) target.classList.add('active');
}

if (tabBtnLocal)
    tabBtnLocal.addEventListener('click', () => switchSettingsTab(tabBtnLocal, 'tab-content-local'));
if (tabBtnRemote)
    tabBtnRemote.addEventListener('click', () => switchSettingsTab(tabBtnRemote, 'tab-content-remote'));
if (tabBtnMcp) tabBtnMcp.addEventListener('click', () => switchSettingsTab(tabBtnMcp, 'tab-content-mcp'));
if (tabBtnExclusions)
    tabBtnExclusions.addEventListener('click', () =>
        switchSettingsTab(tabBtnExclusions, 'tab-content-exclusions')
    );
if (tabBtnPalette)
    tabBtnPalette.addEventListener('click', () => switchSettingsTab(tabBtnPalette, 'tab-content-palette'));

// 🎨 Live Custom Palette Color Event Listeners

function applyCustomPalette() {
    const root = document.documentElement;
    if (palAccentColor) root.style.setProperty('--accent-color', palAccentColor.value);
    if (palUserBg) root.style.setProperty('--user-bg', palUserBg.value);
    if (palBotBg) root.style.setProperty('--bot-bg', palBotBg.value);
    if (palThinkBg) root.style.setProperty('--think-bg', palThinkBg.value);
    if (palTextColor) root.style.setProperty('--text-color', palTextColor.value);

    const savedPalette = {
        textColor: palTextColor ? palTextColor.value : '',
        headerColor: palHeaderColor ? palHeaderColor.value : '',
        accentColor: palAccentColor ? palAccentColor.value : '',
        userBg: palUserBg ? palUserBg.value : '',
        botBg: palBotBg ? palBotBg.value : '',
        thinkBg: palThinkBg ? palThinkBg.value : ''
    };
    try {
        localStorage.setItem('giskard_custom_palette', JSON.stringify(savedPalette));
    } catch (e) {}
}

[palTextColor, palHeaderColor, palAccentColor, palUserBg, palBotBg, palThinkBg].forEach((input) => {
    if (input) {
        input.addEventListener('input', applyCustomPalette);
        input.addEventListener('change', applyCustomPalette);
    }
});
function setPaletteValues(text, header, accent, userBg, botBg, thinkBg) {
    if (palTextColor) palTextColor.value = text;
    if (palHeaderColor) palHeaderColor.value = header;
    if (palAccentColor) palAccentColor.value = accent;
    if (palUserBg) palUserBg.value = userBg;
    if (palBotBg) palBotBg.value = botBg;
    if (palThinkBg) palThinkBg.value = thinkBg;
    applyCustomPalette();
}
if (btnWhite)
    btnWhite.addEventListener('click', () =>
        setPaletteValues('#ffffff', '#ffffff', '#e2e8f0', '#334155', '#1e293b', '#0f172a')
    );
if (btnCyan)
    btnCyan.addEventListener('click', () =>
        setPaletteValues('#f8fafc', '#ffffff', '#38bdf8', '#0284c7', '#0f172a', '#0284c7')
    );
if (btnEmerald)
    btnEmerald.addEventListener('click', () =>
        setPaletteValues('#ecfdf5', '#ffffff', '#34d399', '#059669', '#064e3b', '#022c22')
    );
if (btnPurple)
    btnPurple.addEventListener('click', () =>
        setPaletteValues('#faf5ff', '#ffffff', '#c084fc', '#9333ea', '#3b0764', '#1e1b4b')
    );

try {
    const saved = JSON.parse(localStorage.getItem('giskard_custom_palette') || '{}');
    if (saved.accentColor)
        setPaletteValues(
            saved.textColor,
            saved.headerColor,
            saved.accentColor,
            saved.userBg,
            saved.botBg,
            saved.thinkBg
        );
} catch (e) {}
