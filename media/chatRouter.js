/**
 * Giskard Assistant VSCode Extension — Module: Main Webview Message Router
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

// wave 026: el ciclo de vida del stream vive en chatStreamHandlers.js y los
// resultados de tools en chatToolResults.js; este router delega por tipo.

window.addEventListener('message', (event) => {
    const message = event.data;
    switch (message.type) {
        case 'mcpServersLoaded':
            if (message.servers && Array.isArray(message.servers)) {
                _mcpServersCache = message.servers;
                renderMcpServersList(message.servers);
            }
            break;
        case 'mcpTested':
            const mcpStatusDiv = document.getElementById('mcp-status');
            if (mcpStatusDiv) {
                if (message.ok) {
                    mcpStatusDiv.innerHTML = `<span style="color:#34d399;font-weight:bold;">✓ Conexión MCP Exitosa (${message.ms}ms)</span>`;
                } else {
                    mcpStatusDiv.innerHTML = `<span style="color:#f87171;font-weight:bold;">❌ Error MCP: ${escapeHtml(message.error || 'Sin respuesta')}</span>`;
                }
            }
            break;
        case 'streamStatus':
        case 'streamToken':
        case 'streamComplete':
            handleStreamControlMessage(message);
            break;

        case 'modelFallback': {
            const fromModel = message.from || 'modelo anterior';
            const toModel = message.to || '';
            const fallbackTabId = message.tabId || _activeTabId;
            const fallbackTab = _subTabs.find((t) => t.id === fallbackTabId);
            if (toModel) {
                if (fallbackTab) fallbackTab.model = toModel;
                if (fallbackTabId === _activeTabId) {
                    currentActiveModel = toModel;
                    if (activeModelName) activeModelName.textContent = '🤖 ' + toModel;
                    refreshModelProviderBadge();
                }
            }
            if (typeof appendActivityPill === 'function') {
                appendActivityPill(
                    'Modelo <code>' +
                        escapeHtml(fromModel) +
                        '</code> bloqueado (404 de cuenta). Usando <code>' +
                        escapeHtml(toModel || 'otro modelo') +
                        '</code>.',
                    '⚠️'
                );
            }
            break;
        }

        case 'actionResult':
            if (currentBotMsgDiv) {
                currentBotMsgDiv.textContent = message.message || message.text;
            }
            setGenerationState(false);
            break;
        case 'contextCleared':
            if (messagesDiv) messagesDiv.innerHTML = '';
            currentBotMsgDiv = null;
            currentBotRawText = '';
            currentActiveModel = '';
            if (tokenCounter) tokenCounter.textContent = 'Tokens: 0';
            setGenerationState(false);
            break;

        case 'injectCodeSnippet': {
            // Fix wave 7a: el host envía {contextBlock:{relativePath,startLine,endLine,code,lang}} (webviewContract)
            const cb = message.contextBlock || {};
            if (messagesDiv && cb.code) {
                const ctxDiv = document.createElement('div');
                ctxDiv.className = 'msg context-block';
                ctxDiv.innerHTML =
                    `<span style="font-size:9px; color:#38bdf8; font-weight:bold;">📎 Contexto adjunto (Ctrl+L)</span><br>` +
                    `<span style="opacity:0.7; font-size:9px;">${escapeHtml(cb.relativePath || '')} · Línea ${cb.startLine || '?'}–${cb.endLine || '?'}${cb.lang ? ' · ' + escapeHtml(cb.lang) : ''}</span><br>` +
                    `<pre style="margin:4px 0 0 0; font-size:10px; max-height:80px; overflow:auto;"><code>${escapeHtml(cb.code)}</code></pre>`;
                messagesDiv.appendChild(ctxDiv);
                messagesDiv.scrollTop = messagesDiv.scrollHeight;
            }
            break;
        }

        case 'offlineMode':
            if (offlineBadge) {
                if (message.active) {
                    offlineBadge.classList.add('visible');
                } else {
                    offlineBadge.classList.remove('visible');
                }
            }
            break;

        case 'connectionsLoaded':
            renderConnectionsList(message.connections);
            break;

        case 'connectionTested':
            const connStatusDiv = document.getElementById('connection-status');
            if (connStatusDiv) {
                if (message.ok) {
                    connStatusDiv.innerHTML = `<span style="color:#4ade80;font-weight:bold;">✓ Conectado (${message.ms}ms) — HTTP ${message.status}</span>`;
                } else {
                    connStatusDiv.innerHTML = `<span style="color:#f87171;font-weight:bold;">❌ Falló (${message.ms}ms): ${escapeHtml(message.error)}</span>`;
                }
            }
            break;

        case 'openSettings':
            if (settingsModal) {
                settingsModal.style.display = 'flex';
            }
            break;

        case 'selectTheme':
            const themePreset = (message.theme || message.preset || '').toLowerCase();
            if (themePreset.includes('white') || themePreset.includes('light'))
                setPaletteValues('#ffffff', '#ffffff', '#e2e8f0', '#334155', '#1e293b', '#0f172a');
            else if (themePreset.includes('cyan') || themePreset.includes('neon'))
                setPaletteValues('#f8fafc', '#ffffff', '#38bdf8', '#0284c7', '#0f172a', '#0284c7');
            else if (themePreset.includes('emerald') || themePreset.includes('midnight'))
                setPaletteValues('#ecfdf5', '#ffffff', '#34d399', '#059669', '#064e3b', '#022c22');
            else setPaletteValues('#faf5ff', '#ffffff', '#c084fc', '#9333ea', '#3b0764', '#1e1b4b');
            break;

        case 'clearMessages':
            if (messagesDiv) {
                messagesDiv.innerHTML = '';
                currentBotMsgDiv = null;
                currentBotRawText = '';
            }
            {
                // No persistir el HTML anterior: la pestaña activa también se limpia.
                const clearTab = _subTabs.find((t) => t.id === _activeTabId);
                if (clearTab) {
                    clearTab.messagesHtml = '';
                    clearTab.rawText = '';
                    clearTab.isGenerating = false;
                }
            }
            setGenerationState(false);
            persistChatHistory();
            break;

        case 'chatHistoryRestored':
            restoreChatHistory(message.tabs);
            break;

        case 'setEnabledModels':
            console.log('[Giskard Webview] setEnabledModels payload:', message.enabledModels);
            if (Array.isArray(message.enabledModels)) {
                _enabledModelsCache = message.enabledModels.map(cleanModelName).filter(Boolean);
                _allModelsCache = _enabledModelsCache.slice();
                reconcileActiveModel();
                if (activeModelName) {
                    activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
                }
                refreshModelProviderBadge(); // el badge sigue al modelo activo (wave 014)
                renderPopoverLists();
            }
            break;

        case 'toolPermissionMode':
            _toolPermissionMode = message.mode === 'auto' ? 'auto' : 'ask';
            break;
        case 'toolCheckConfig':
            // Wave 100: auto-chequeo tras escribir (default off).
            _autoCheckAfterWrite = Boolean(message.autoCheck);
            break;
        case 'permissionSettings':
            if (typeof applyPermissionSettings === 'function') {
                applyPermissionSettings(message);
            }
            break;

        case 'chatConfig':
            // Wave 039: modo de historial — al cambiar de modelo con aislamiento
            // activo se avisa que arranca un contexto nuevo (o pestaña nueva).
            _isolateHistory = Boolean(message.isolateHistoryByModel);
            // Wave 043: timeout de aprobación (0 = la tarjeta espera sin límite).
            _toolApprovalTimeout = Math.max(0, Math.floor(Number(message.toolApprovalTimeout) || 0));
            break;

        case 'toolLoopLimits':
            // Presupuesto anti-bucle configurable (wave 022/023). El host lo
            // acota a [1, 50] rondas y fija los tokens según el modelo real.
            _maxToolRounds = Math.min(50, Math.max(1, parseInt(message.maxRounds, 10) || 24));
            if (message.contextTokens !== undefined) {
                var ctxTokens = Math.floor(Number(message.contextTokens));
                if (isFinite(ctxTokens) && ctxTokens > 0) _toolContextTokens = ctxTokens;
            }
            break;

        case 'modelsList':
            console.log('[Giskard Webview] modelsList payload:', message);
            if (Array.isArray(message.enabledModels)) {
                _enabledModelsCache = message.enabledModels.map(cleanModelName).filter(Boolean);
            }
            // Regla del picker: SOLO los modelos habilitados en el sidebar
            _allModelsCache = _enabledModelsCache.slice();
            // Mapa modelo → proveedor (badge del picker). Desambiguación: el
            // mismo id puede existir en varios catálogos (p. ej. nvidia/nemotron
            // está en NIM y en OpenRouter) — gana el proveedor específico sobre
            // el agregador.
            _modelProviderMap = {};
            const AGGREGATOR_TAGS = ['OPENROUTER'];
            if (Array.isArray(message.groups)) {
                message.groups.forEach((g) => {
                    if (g && Array.isArray(g.models)) {
                        g.models.forEach((m) => {
                            const key = cleanModelName(m);
                            if (!key) return;
                            const tag = (g.connectionTag || '').toUpperCase();
                            const prev = _modelProviderMap[key];
                            if (!prev || (AGGREGATOR_TAGS.includes(prev) && !AGGREGATOR_TAGS.includes(tag))) {
                                _modelProviderMap[key] = tag;
                            }
                        });
                    }
                });
            }
            if (Array.isArray(message.localModels)) {
                message.localModels.forEach((m) => {
                    if (m && !_modelProviderMap[cleanModelName(m)])
                        _modelProviderMap[cleanModelName(m)] = 'OLLAMA';
                });
            }

            if (!currentActiveModel) {
                currentActiveModel = _enabledModelsCache[0] || _allModelsCache[0] || '';
            }
            reconcileActiveModel();

            const activeCurTab = _subTabs.find((t) => t.id === _activeTabId);
            if (activeCurTab) {
                if (!activeCurTab.model && currentActiveModel) {
                    activeCurTab.model = currentActiveModel;
                }
                if (activeModelName) {
                    activeModelName.textContent =
                        '🤖 ' + (activeCurTab.model || currentActiveModel || 'Modelo');
                }
            }

            if (message.connectionMode || message.connectionTag) {
                _connBadgeState = {
                    mode: message.connectionMode || '',
                    tag: message.connectionTag || ''
                };
            }
            refreshModelProviderBadge();

            renderSubTabs();
            renderPopoverLists();
            break;

        case 'toolReadFileResult':
        case 'toolMcpResult':
        case 'toolListDirResult':
        case 'toolSearchResult':
        case 'toolGlobResult':
        case 'toolWebSearchResult':
        case 'toolWebFetchResult':
        case 'toolWriteFileResult':
        case 'toolExecResult':
        case 'toolCheckResult':
            handleToolResultMessage(message);
            break;

        case 'streamAborted':
        case 'streamError':
        case 'settingsError':
            handleStreamControlMessage(message);
            break;
        case 'permissionSettingsError':
            if (typeof applyPermissionError === 'function') {
                applyPermissionError(message);
            }
            break;
    }
});

// Send ready signal to host on startup
vscode.postMessage({ type: 'webviewReady' });
vscode.postMessage({ type: 'fetchModels' });
vscode.postMessage({ type: 'restoreChatHistory' });
