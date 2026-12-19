/**
 * Giskard Assistant VSCode Extension — Module: Main Chat Controller (wiring & send)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

if (modelSelect) {
    modelSelect.addEventListener('change', updateTokenCounter);
}

if (promptInput) promptInput.value = '';

// Wave 096: hook del harness — abre el chat como pestaña de editor sin
// depender de la paleta ni del foco.
const openChatPanelBtn = document.getElementById('open-chat-panel');
if (openChatPanelBtn) {
    openChatPanelBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'openChatPanel' });
    });
}

// Wave 108: hook del harness — traer el chat al frente cuando write_file abrió
// el archivo en el editor (la tarjeta de la tool siguiente queda detrás).
const focusChatBtn = document.getElementById('focus-chat');
if (focusChatBtn) {
    focusChatBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'focusChat' });
    });
}

if (clearCtxBtn) {
    clearCtxBtn.addEventListener('click', () => {
        // Wave 086: el chat (y su cassette del harness) se van a la basura juntos.
        const deadTab = _subTabs.find(function (t) {
            return t.id === _activeTabId;
        });
        if (deadTab && deadTab.chatId) {
            vscode.postMessage({ type: 'chatDeleted', chatId: deadTab.chatId });
            deadTab.chatId = 'chat-' + Math.random().toString(36).slice(2, 10);
        }
        vscode.postMessage({ type: 'clearContext' });
    });
}

if (openSettingsBtn) {
    openSettingsBtn.addEventListener('click', () => {
        if (settingsModal) settingsModal.style.display = 'flex';
        vscode.postMessage({ type: 'loadConnections' });
        vscode.postMessage({ type: 'loadMcpServers' });
        vscode.postMessage({ type: 'fetchModels' });
    });
}

if (closeModalBtn) {
    closeModalBtn.addEventListener('click', () => {
        if (settingsModal) settingsModal.style.display = 'none';
    });
}

if (settingsModal) {
    settingsModal.addEventListener('click', (e) => {
        if (e.target === settingsModal) {
            settingsModal.style.display = 'none';
        }
    });
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && settingsModal.style.display === 'flex') {
            settingsModal.style.display = 'none';
        }
    });
}

if (compressBtn) {
    compressBtn.addEventListener('click', () => {
        let historyText = '';
        messagesDiv.querySelectorAll('.msg').forEach((m) => {
            const isUser = m.classList.contains('user');
            historyText += (isUser ? 'Usuario: ' : 'IA: ') + m.textContent + '\n';
        });

        if (!historyText.trim()) return;

        const bMsg = document.createElement('div');
        bMsg.className = 'msg bot';
        bMsg.textContent = '🧠 Guardando contexto en la memoria del backend local...';
        messagesDiv.appendChild(bMsg);
        currentBotMsgDiv = bMsg;
        currentBotRawText = '';

        vscode.postMessage({ type: 'compressMemory', history: historyText });
    });
}

if (addCtxBtn) {
    addCtxBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ctxMenu) ctxMenu.style.display = ctxMenu.style.display === 'flex' ? 'none' : 'flex';
    });
}

document.addEventListener('click', () => {
    if (ctxMenu) ctxMenu.style.display = 'none';
});
if (ctxGraphify) {
    ctxGraphify.addEventListener('click', () => {
        vscode.postMessage({ type: 'runGraphify' });
        if (ctxMenu) ctxMenu.style.display = 'none';
    });
}
if (ctxSkills) {
    ctxSkills.addEventListener('click', () => {
        vscode.postMessage({ type: 'fetchSkills' });
        if (ctxMenu) ctxMenu.style.display = 'none';
    });
}
function setGenerationState(isGenerating) {
    if (sendBtn) sendBtn.style.display = isGenerating ? 'none' : 'inline-block';
    if (stopBtn) stopBtn.style.display = isGenerating ? 'inline-block' : 'none';
}

/** Crea la burbuja del bot que recibirá un stream nuevo. */
function createBotBubble(text, tabId) {
    const bMsg = document.createElement('div');
    bMsg.className = 'msg bot';
    bMsg.setAttribute('data-streaming', 'true');
    if (tabId) bMsg.setAttribute('data-tab-id', tabId);
    bMsg.textContent = text || 'Pensando…';
    messagesDiv.appendChild(bMsg);
    currentBotMsgDiv = bMsg;
    currentBotRawText = '';
    if (messagesDiv) messagesDiv.scrollTop = messagesDiv.scrollHeight;
    return bMsg;
}

/** Solo la burbuja que está recibiendo tokens, nunca la última respuesta vieja. */
function getStreamingBotMsgDiv(tabId) {
    const targetTabId = tabId || _activeTabId;
    if (targetTabId !== _activeTabId) return null;
    if (
        currentBotMsgDiv &&
        document.body.contains(currentBotMsgDiv) &&
        currentBotMsgDiv.getAttribute('data-streaming') === 'true'
    ) {
        return currentBotMsgDiv;
    }
    return messagesDiv ? messagesDiv.querySelector('.msg.bot[data-streaming="true"]') : null;
}

/** Stream iniciado por el host (p. ej. aprobar un plan) sin burbuja previa. */
function ensureStreamingBotMsgDiv(placeholder, tabId) {
    const existing = getStreamingBotMsgDiv(tabId);
    if (existing) return existing;
    const targetTabId = tabId || _activeTabId;
    const targetTab = _subTabs.find((t) => t.id === targetTabId);
    if (targetTab) targetTab.isGenerating = true;
    if (targetTabId !== _activeTabId || !messagesDiv) return null;
    const bubble = createBotBubble(placeholder || 'Pensando…', targetTabId);
    setGenerationState(true);
    return bubble;
}

/**
 * El usuario aprobó un plan: la ejecución es una generación nueva. Sin esto
 * el host reutilizaba la respuesta anterior (que contenía el plan) y el
 * webview parecía no reaccionar al botón.
 */
function beginPlanExecution(modelName, tabId) {
    const targetTabId = tabId || _activeTabId;
    const targetTab = _subTabs.find((t) => t.id === targetTabId);
    if (targetTab) {
        targetTab.isGenerating = true;
        targetTab.rawText = '';
        if (modelName) targetTab.model = modelName;
    }
    if (targetTabId !== _activeTabId || !messagesDiv) return;
    createBotBubble('Ejecutando plan…', targetTabId);
    setGenerationState(true);
}

if (stopBtn) {
    stopBtn.addEventListener('click', () => {
        // Wave 062: abortar también los follow-ups pendientes del webview.
        _userStoppedGeneration = true;
        if (_readFileTimer) {
            clearTimeout(_readFileTimer);
            _readFileTimer = null;
        }
        _readFilesBatch = [];
        _pendingFollowUpBatch = null;
        vscode.postMessage({ type: 'stopGeneration' });
        setGenerationState(false);
    });
}

if (ctxPython)
    ctxPython.addEventListener('click', () => {
        vscode.postMessage({ type: 'actionBtn', action: 'python3 -m unittest' });
        if (ctxMenu) ctxMenu.style.display = 'none';
    });

if (sendBtn) sendBtn.addEventListener('click', () => send());

if (promptInput) {
    promptInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
        }
    });
}

function send(isAutoFollowUp) {
    if (!promptInput) return;
    const prompt = promptInput.value.trim();
    if (!prompt) return;

    // El follow-up automatico no debe reemplazar la pregunta original del
    // turno: buildToolFollowUp la usa como footer en cada ronda.
    if (!isAutoFollowUp) _lastUserPrompt = prompt;
    // Anti-loop (wave 013/023): los caps y el contexto de tools se resetean
    // SOLO en envíos reales del usuario; el re-prompt automático de
    // flushToolBatch (true) los conserva durante todo el turno.
    if (!isAutoFollowUp) {
        _userStoppedGeneration = false;
        _toolBatchDeferred = false;
        _toolCallDepth = 0;
        _toolReinjectCount = 0;
        _malformedToolRetries = 0;
        if (typeof resetTurnToolContext === 'function') resetTurnToolContext();
        else _turnToolResults = [];
    }

    // El follow-up automatico lleva decenas de miles de tokens de contexto de
    // tools: no se pinta como burbuja de usuario (seria texto gigante y
    // engañoso, el usuario no lo escribio).
    if (!isAutoFollowUp) {
        const uMsg = document.createElement('div');
        uMsg.className = 'msg user';
        uMsg.textContent = prompt;
        messagesDiv.appendChild(uMsg);
    }

    promptInput.value = '';

    // Wave 019: nunca enviar un id que ya no está habilitado (p. ej. el modelo
    // bloqueado tras un 404). Se reconcilia antes de fijar el modelo del tab.
    currentActiveModel = ensureActiveModelSelectable();

    const activeTabId = _activeTabId;
    const curTab = _subTabs.find((t) => t.id === activeTabId);
    if (curTab) {
        curTab.isGenerating = true;
        curTab.model = currentActiveModel;
        // Nueva generación: el acumulador del tab no debe arrastrar la respuesta anterior.
        curTab.rawText = '';
    }

    createBotBubble('Pensando...', activeTabId);
    currentActiveModel = currentActiveModel || _enabledModelsCache[0] || '';
    refreshModelProviderBadge(); // wave 014: badge = proveedor del modelo que envía

    updateTokenCounter();

    vscode.postMessage({
        type: 'sendPrompt',
        prompt: prompt,
        model: currentActiveModel,
        tabId: activeTabId,
        chatId: (curTab && curTab.chatId) || '',
        includeActiveFile: incFileCheckbox ? incFileCheckbox.checked : false,
        contextType: selectedContextType,
        autoFollowUp: !!isAutoFollowUp
    });

    selectedContextType = 'none';
    if (addCtxBtn) addCtxBtn.textContent = '+ Context';
    setGenerationState(true);
}

// ── Wave 014: Ctrl+C confiable sobre texto seleccionado del chat ────────────
// En webviews de VSCode, Ctrl+C a menudo lo captura el workbench (el foco de
// teclado no entra al iframe) o el contexto de clipboard del webview lo
// bloquea. Si hay selección activa, interceptamos y copiamos por el canal
// confiable del host (copyToClipboard — mismo que usa el botón 📋).
window.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'c' || e.key === 'C')) {
        var sel = '';
        try {
            sel = window.getSelection ? String(window.getSelection() || '') : '';
        } catch (err) {
            sel = '';
        }
        if (sel && sel.trim()) {
            e.preventDefault();
            e.stopPropagation();
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(sel).catch(function () {});
                }
            } catch (err) {
                /* sin permiso en el webview — el host lo hace */
            }
            vscode.postMessage({ type: 'copyToClipboard', text: sel });
        }
    }
});

// ── Wave 039: jump-to-bottom (opencode-style) ───────────────────────────────
// Al scrollear lejos del final aparece el flotante "↓"; un clic te lleva al
// último mensaje. Se oculta solo cuando estás al final.
(function () {
    const jumpBtn = document.getElementById('jump-to-bottom');
    const messagesEl = document.getElementById('messages');
    if (!jumpBtn || !messagesEl) return;

    const refresh = function () {
        const distance = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
        const farFromBottom = distance > 240;
        jumpBtn.classList.toggle('visible', farFromBottom);
        // Wave 076: el autoscroll del stream respeta al que está leyendo arriba.
        if (distance < 40) _autoFollowStream = true;
        else if (distance > 120) _autoFollowStream = false;
    };
    messagesEl.addEventListener('scroll', refresh, { passive: true });
    jumpBtn.addEventListener('click', function () {
        messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: 'smooth' });
        jumpBtn.classList.remove('visible');
        _autoFollowStream = true;
    });
    refresh();
})();
