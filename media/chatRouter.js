/**
 * Giskard Assistant VSCode Extension — Module: Main Webview Message Router
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

/**
 * Encola el resultado de una tool (éxito o error) para re-inyectarlo al
 * modelo. Antes los errores solo pintaban un pill y cortaban el turno: el
 * modelo nunca se enteraba del fallo y el chat quedaba pegado tras
 * "Listando...". Ahora el error vuelve al loop para que pueda corregir.
 */
function queueToolFeedback(label, content) {
    recordToolResult(label, content);
    if (_readFileTimer) clearTimeout(_readFileTimer);
    _readFileTimer = setTimeout(flushToolBatch, 600);
}

// ── Main Webview Message Router ─────────────────────────────────────
window.addEventListener('message', (event) => {
    const message = event.data;
    switch (message.type) {
        case 'mcpServersLoaded':
            if (message.servers && Array.isArray(message.servers)) {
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
        case 'streamStatus': {
            const targetTabId = message.tabId || _activeTabId;
            const _phase = message.phase;
            const _prov = escapeHtml(message.provider || 'servidor');
            const _local = message.isLocal;
            const _icon = _local ? '🔌' : '🌐';
            const _icon2 = _local ? '⚙️' : '📡';
            const statusHtml =
                _phase === 'connecting'
                    ? `<span style="opacity:0.65;font-size:11px;font-style:italic;">${_icon} Conectando a <b>${_prov}</b>…</span>`
                    : `<span style="opacity:0.65;font-size:11px;font-style:italic;">${_icon2} Conexión establecida — Generando respuesta…</span>`;

            if (targetTabId === _activeTabId) {
                let targetDiv =
                    typeof getStreamingBotMsgDiv === 'function'
                        ? getStreamingBotMsgDiv(targetTabId)
                        : getActiveBotMsgDiv(targetTabId);
                if (!targetDiv && typeof ensureStreamingBotMsgDiv === 'function') {
                    targetDiv = ensureStreamingBotMsgDiv(statusHtml, targetTabId);
                }
                if (targetDiv) targetDiv.innerHTML = statusHtml;
            } else {
                const targetTab = _subTabs.find((t) => t.id === targetTabId);
                if (targetTab) {
                    const tempContainer = document.createElement('div');
                    tempContainer.innerHTML = targetTab.messagesHtml || '';
                    let botDiv = tempContainer.querySelector('.msg.bot[data-streaming="true"]');
                    if (!botDiv) {
                        const botMsgs = tempContainer.querySelectorAll('.msg.bot');
                        if (botMsgs.length > 0) botDiv = botMsgs[botMsgs.length - 1];
                    }
                    if (botDiv) {
                        botDiv.innerHTML = statusHtml;
                        targetTab.messagesHtml = tempContainer.innerHTML;
                    }
                }
            }
            break;
        }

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

        case 'streamToken': {
            const targetTabId = message.tabId || _activeTabId;
            const targetTab = _subTabs.find((t) => t.id === targetTabId);
            if (targetTab) {
                targetTab.rawText = (targetTab.rawText || '') + message.token;
            }

            if (targetTabId === _activeTabId) {
                let targetTokenDiv =
                    typeof getStreamingBotMsgDiv === 'function'
                        ? getStreamingBotMsgDiv(targetTabId)
                        : getActiveBotMsgDiv(targetTabId);
                if (!targetTokenDiv && typeof ensureStreamingBotMsgDiv === 'function') {
                    targetTokenDiv = ensureStreamingBotMsgDiv('Pensando…', targetTabId);
                }
                const isNearBottom = messagesDiv
                    ? messagesDiv.scrollHeight - messagesDiv.scrollTop - messagesDiv.clientHeight < 60
                    : false;

                currentBotRawText = targetTab ? targetTab.rawText : currentBotRawText;
                if (targetTokenDiv) {
                    scheduleStreamRender(
                        targetTokenDiv,
                        currentBotRawText,
                        message.model || currentActiveModel
                    );
                }

                if (messagesDiv && isNearBottom) {
                    messagesDiv.scrollTop = messagesDiv.scrollHeight;
                }
                updateTokenCounter();
            } else if (targetTab) {
                scheduleTabStreamRender(targetTab, message.model || targetTab.model);
            }
            break;
        }

        case 'streamComplete': {
            const targetTabId = message.tabId || _activeTabId;
            const targetTab = _subTabs.find((t) => t.id === targetTabId);
            if (targetTab) targetTab.isGenerating = false;

            var rawFull = targetTab ? targetTab.rawText || '' : currentBotRawText;
            // Wave 015: dispatch e historial se deciden SOLO por la respuesta
            // visible — un tool call de ejemplo dentro del razonamiento no debe
            // ejecutarse. El texto visual conserva <think> para separarlo.
            var answerOnly = stripThinking(rawFull);
            var parsed = parseToolCalls(rawFull);
            var parsedAnswer = parseToolCalls(answerOnly);
            var hadTools = parsedAnswer.toolCalls.length > 0;
            var pendingPlan = extractPlan(answerOnly);
            var displayText = hadTools ? parsed.cleanText : rawFull;
            if (pendingPlan) {
                displayText =
                    displayText.replace(/\[PLAN\][\s\S]*?\[\/END_PLAN\]/g, '').trim() ||
                    '📋 La IA propuso un plan:';
            }

            if (targetTabId === _activeTabId) {
                const targetCompDiv = getActiveBotMsgDiv(targetTabId);
                if (targetCompDiv) {
                    targetCompDiv.removeAttribute('data-streaming');
                    updateBotMessageDisplay(
                        targetCompDiv,
                        displayText,
                        message.model || currentActiveModel,
                        false
                    );
                    // Wave 014/015: copiar solo la respuesta visible, sin razonamiento
                    addMessageCopyButton(targetCompDiv, stripThinking(displayText) || answerOnly);
                }
                currentBotMsgDiv = null;
                currentBotRawText = rawFull;
                updateTokenCounter();
                setGenerationState(false);
            } else if (targetTab) {
                const tempContainer = document.createElement('div');
                tempContainer.innerHTML = targetTab.messagesHtml || '';
                let botDiv = tempContainer.querySelector('.msg.bot[data-streaming="true"]');
                if (!botDiv) {
                    const botMsgs = tempContainer.querySelectorAll('.msg.bot');
                    if (botMsgs.length > 0) botDiv = botMsgs[botMsgs.length - 1];
                }
                if (botDiv) {
                    botDiv.removeAttribute('data-streaming');
                    updateBotMessageDisplay(botDiv, displayText, message.model || targetTab.model, false, false);
                    addMessageCopyButton(botDiv, stripThinking(displayText) || answerOnly);
                    targetTab.messagesHtml = tempContainer.innerHTML;
                }
            }

            // Fase 3b: model proposed a plan — show approve/discard UI, do NOT execute tools yet
            // Wave 013 — anti double-dispatch: si el agente host-side ya ejecutó
            // los tool calls (message.hostManaged), el webview NO debe
            // re-dispatcharlos (re-leía los mismos archivos y re-inyectaba el
            // prompt duplicado hasta agotar el contexto = muerte silenciosa).
            // Para flujos webview-side (remoto, giskard-sys /llm/stream), el
            // límite real es el presupuesto de tokens (wave 023); las rondas
            // solo son un fusible anti-bucle configurable.
            var _canDispatch =
                hadTools &&
                targetTabId === _activeTabId &&
                !message.hostManaged &&
                _toolCallDepth < _maxToolRounds;
            if (pendingPlan && targetTabId === _activeTabId) {
                showPlanCard(pendingPlan, message.model || currentActiveModel, targetTabId);
            } else if (_canDispatch) {
                _toolCallDepth++;
                setTimeout(function () {
                    dispatchToolCalls(parsedAnswer.toolCalls);
                }, 80);
            } else if (hadTools && targetTabId === _activeTabId && !message.hostManaged) {
                appendSystemMessage(
                    '⛔ Tope de seguridad de rondas de tools alcanzado (' +
                        _maxToolRounds +
                        '). El límite real es el presupuesto de tokens (' +
                        (_toolContextTokens || 0) +
                        ' por ronda); el fusible evita un bucle patológico. ' +
                        'Envía un mensaje nuevo o ajusta <code>giskard-assistant.maxToolRounds</code> en Settings.',
                    '🛡️'
                );
            }
            persistChatHistory();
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
                    if (m && !_modelProviderMap[cleanModelName(m)]) _modelProviderMap[cleanModelName(m)] = 'OLLAMA';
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
            if (message.error) {
                appendActivityPill(
                    '❌ Error reading <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'read_file ' + (message.path || ''),
                    'ERROR leyendo el archivo: ' + message.error
                );
            } else {
                vscode.postMessage({ type: 'openFile', relativePath: message.path });
                appendActivityPill(
                    'Read 1 file ➔ <code>' +
                        escapeHtml(message.path) +
                        '</code> (' +
                        (message.content || '').length +
                        ' chars)',
                    '🔍'
                );
                recordToolResult(message.path, message.content);
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(flushToolBatch, 600);
            }
            break;

        case 'toolListDirResult':
            if (message.error) {
                appendActivityPill(
                    '❌ Error listando <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'list_dir ' + (message.path || '.'),
                    'ERROR listando el directorio: ' + message.error
                );
            } else {
                appendActivityPill(
                    '📂 <code>' +
                        escapeHtml(message.path) +
                        '</code> — ' +
                        (message.listing ? message.listing.split('\n').length : 0) +
                        ' entradas',
                    '📂'
                );
                recordToolResult(
                    message.path + ' (listado)',
                    message.listing || '(vacío)'
                );
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolSearchResult':
            if (message.error) {
                appendActivityPill('❌ Error buscando: ' + escapeHtml(message.error), '❌');
                queueToolFeedback(
                    'search ' + (message.query || ''),
                    'ERROR buscando: ' + message.error
                );
            } else {
                var sFiles = Array.isArray(message.files) ? message.files : [];
                appendActivityPill(
                    '🔍 «' + escapeHtml(message.query) + '» → ' + sFiles.length + ' resultados',
                    '🔍'
                );
                recordToolResult(
                    'search:' + message.query,
                    sFiles.length ? sFiles.join('\n') : '(sin resultados)'
                );
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolGlobResult':
            if (message.error) {
                appendActivityPill('❌ Error en glob: ' + escapeHtml(message.error), '❌');
                queueToolFeedback(
                    'glob ' + (message.pattern || '**/*'),
                    'ERROR en glob: ' + message.error
                );
            } else {
                var gFiles = Array.isArray(message.files) ? message.files : [];
                appendActivityPill(
                    '🗂️ ' + escapeHtml(message.pattern || '**/*') + ' → ' + gFiles.length + ' archivos',
                    '🗂️'
                );
                recordToolResult(
                    'glob:' + (message.pattern || '**/*'),
                    gFiles.length ? gFiles.join('\n') : '(sin resultados)'
                );
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolWriteFileResult':
            if (message.error) {
                appendActivityPill(
                    '❌ Error aplicando diff a <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'write_file ' + (message.path || ''),
                    'ERROR aplicando cambios: ' + message.error
                );
            } else if (message.diffOpened) {
                appendActivityPill(
                    'Abierto cambio in-place para <code>' +
                        escapeHtml(message.path) +
                        '</code> — Acepta o rechaza en el editor.',
                    '📝'
                );
            } else if (message.success) {
                appendActivityPill('Cambios aplicados a <code>' + escapeHtml(message.path) + '</code>', '✅');
            }
            break;

        case 'toolExecResult':
            if (message.error) {
                appendActivityPill('❌ Error ejecutando: ' + escapeHtml(message.error), '❌');
                queueToolFeedback(
                    'exec ' + (message.command || ''),
                    'ERROR ejecutando comando: ' + message.error
                );
            } else {
                appendActivityPill(
                    'Ejecutó comando en terminal:<br><pre style="font-size:9px;margin:4px 0;max-height:120px;overflow:auto;">' +
                        escapeHtml(message.output || '(sin salida)') +
                        '</pre>',
                    '⚡'
                );
            }
            break;

        case 'streamAborted': {
            const targetTabId = message.tabId || _activeTabId;
            const targetTab = _subTabs.find((t) => t.id === targetTabId);
            if (targetTab) targetTab.isGenerating = false;

            var rawPartial = targetTab ? targetTab.rawText || '' : currentBotRawText;
            var partialText = rawPartial.trim()
                ? rawPartial
                : message.partial || '⛔ Generación detenida por el usuario.';
            if (targetTab) targetTab.rawText = partialText;

            if (targetTabId === _activeTabId) {
                const targetAbortDiv = getActiveBotMsgDiv(targetTabId);
                if (targetAbortDiv) {
                    targetAbortDiv.removeAttribute('data-streaming');
                    updateBotMessageDisplay(
                        targetAbortDiv,
                        partialText,
                        message.model || currentActiveModel,
                        false
                    );
                    addMessageCopyButton(targetAbortDiv, stripThinking(partialText) || partialText);
                }
                currentBotMsgDiv = null;
                currentBotRawText = partialText;
                updateTokenCounter();
                setGenerationState(false);
            } else if (targetTab) {
                const tempContainer = document.createElement('div');
                tempContainer.innerHTML = targetTab.messagesHtml || '';
                let botDiv = tempContainer.querySelector('.msg.bot[data-streaming="true"]');
                if (!botDiv) {
                    const botMsgs = tempContainer.querySelectorAll('.msg.bot');
                    if (botMsgs.length > 0) botDiv = botMsgs[botMsgs.length - 1];
                }
                if (botDiv) {
                    botDiv.removeAttribute('data-streaming');
                    updateBotMessageDisplay(
                        botDiv,
                        partialText,
                        message.model || targetTab.model,
                        false,
                        false
                    );
                    addMessageCopyButton(botDiv, stripThinking(partialText) || partialText);
                    targetTab.messagesHtml = tempContainer.innerHTML;
                }
            }
            persistChatHistory();
            break;
        }

        case 'streamError':
        case 'settingsError': {
            const targetTabId = message.tabId || _activeTabId;
            const targetTab = _subTabs.find((t) => t.id === targetTabId);
            if (targetTab) targetTab.isGenerating = false;

            let errText = message.error || 'Unknown error';
            if (errText.indexOf('os error 2') !== -1 || errText.indexOf('No such file') !== -1) {
                errText = `⚠️ CLI tool '${(message.model || currentActiveModel).replace('cli:', '')}' is not installed.\n\n💡 Use Local Swarm models (Ollama) or configure a Remote API Key in Settings ⚙️.`;
            }
            const formattedErr = errText.startsWith('⚠️')
                ? errText
                : `⚠️ **Connection Error**:\n\n${errText}`;

            if (targetTabId === _activeTabId) {
                const targetErrDiv = getActiveBotMsgDiv(targetTabId);
                if (targetErrDiv) {
                    targetErrDiv.removeAttribute('data-streaming');
                    updateBotMessageDisplay(
                        targetErrDiv,
                        formattedErr,
                        message.model || currentActiveModel,
                        false
                    );
                }
                currentBotMsgDiv = null;
                currentBotRawText = '';
                setGenerationState(false);
            } else if (targetTab) {
                const tempContainer = document.createElement('div');
                tempContainer.innerHTML = targetTab.messagesHtml || '';
                let botDiv = tempContainer.querySelector('.msg.bot[data-streaming="true"]');
                if (!botDiv) {
                    const botMsgs = tempContainer.querySelectorAll('.msg.bot');
                    if (botMsgs.length > 0) botDiv = botMsgs[botMsgs.length - 1];
                }
                if (botDiv) {
                    botDiv.removeAttribute('data-streaming');
                    updateBotMessageDisplay(botDiv, formattedErr, message.model || targetTab.model, false, false);
                    targetTab.messagesHtml = tempContainer.innerHTML;
                }
            }
            break;
        }
    }
});

// Send ready signal to host on startup
vscode.postMessage({ type: 'webviewReady' });
vscode.postMessage({ type: 'fetchModels' });
vscode.postMessage({ type: 'restoreChatHistory' });
