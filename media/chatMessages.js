/**
 * Giskard Assistant VSCode Extension — Module: Message Rendering & History
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

/** Flush accumulated tool results (files read, dirs listed, searches) back to the model */
function flushToolBatch() {
    if (_readFilesBatch.length > 0 && _lastUserPrompt) {
        // Anti-loop (wave 013): cap de re-inyecciones automáticas por turno.
        // Sin esto, el ciclo leer-archivos → re-prompt → volver a leer agota la
        // ventana de contexto y el modelo muere en silencio.
        if (_toolReinjectCount >= _maxToolRounds) {
            _readFilesBatch = [];
            appendSystemMessage(
                '⛔ Límite de rondas de tools alcanzado (' +
                    _maxToolRounds +
                    ' por turno). El bucle «leer → re-preguntar» se detuvo para no agotar el contexto. ' +
                    'Envía un mensaje nuevo para continuar o sube <code>giskard-assistant.maxToolRounds</code> en Settings.',
                '🛡️'
            );
            return;
        }
        _toolReinjectCount++;
        var combinedContent = _readFilesBatch
            .map(function (item) {
                var content = item.content || '';
                if (content.length > 6000) {
                    content =
                        content.substring(0, 6000) +
                        '\n... [Contenido truncado a 6000 caracteres para seguridad de contexto]';
                }
                return 'File `' + item.path + '`:\n```\n' + content + '\n```';
            })
            .join('\n\n');
        var followUp =
            '[Contenido de los archivos leídos del workspace]:\n\n' +
            combinedContent +
            '\n\nCon base en la información de estos archivos del proyecto, responde a la solicitud del usuario:\n' +
            _lastUserPrompt;
        // Hard cap on re-injected content: keep it inside the local model context window
        // (32K tokens ≈ 24K chars of code) so the follow-up generation never overflows.
        if (followUp.length > 24000) {
            followUp =
                followUp.substring(0, 24000) +
                '\n\n... [Contenido combinado truncado para no desbordar la ventana de contexto del modelo local]';
        }
        _readFilesBatch = [];
        if (promptInput) {
            promptInput.value = followUp;
            setTimeout(function () {
                send(true); // isAutoFollowUp=true: no resetea los caps anti-loop
            }, 300);
        }
    }
}

/**
 * Wave 014: botón «📋 Copiar» por mensaje del bot — copia el texto completo
 * de la respuesta al portapapeles. La selección manual sobre el markdown
 * renderizado falla a menudo en webviews; el botón usa el canal confiable
 * copyToClipboard del host (mismo que los bloques de código).
 */
function addMessageCopyButton(div, text) {
    if (!div || !text || !text.trim()) return;
    if (div.querySelector('.msg-copy-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'msg-copy-btn';
    btn.textContent = '📋 Copiar';
    // El texto se guarda como atributo para que el botón siga funcionando
    // después de restaurar el historial (innerHTML no conserva `onclick`).
    btn.setAttribute('data-copy-text', text);
    btn.style.cssText =
        'display:inline-block;margin-top:6px;padding:3px 10px;font-size:10px;cursor:pointer;' +
        'background:rgba(255,255,255,0.06);color:var(--vscode-descriptionForeground,#9ca3af);' +
        'border:1px solid var(--vscode-input-border,#374151);border-radius:4px;user-select:none;';
    div.appendChild(btn);
}

/** Delegación global: cubre botones nuevos y restaurados desde historial. */
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('.msg-copy-btn') : null;
        if (!btn) return;
        let payload = btn.getAttribute('data-copy-text') || '';
        if (!payload) {
            const msg = btn.closest('.msg');
            const answer = msg ? msg.querySelector('.answer-content') : null;
            payload = answer ? answer.innerText : msg ? msg.innerText.replace('📋 Copiar', '').trim() : '';
        }
        if (!payload) return;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(payload).catch(function () {});
            }
        } catch (err) {
            /* sin permiso de clipboard en el webview — cae al host */
        }
        vscode.postMessage({ type: 'copyToClipboard', text: payload });
        btn.textContent = '✓ Copiado';
        setTimeout(function () {
            btn.textContent = '📋 Copiar';
        }, 1500);
    });
}

/** Fase 3b: render the model's [PLAN] with Approve/Discard buttons */
function showPlanCard(planText, modelName, tabId) {
    if (!messagesDiv) return;
    const card = document.createElement('div');
    card.className = 'msg bot system-tool-msg';
    card.style.cssText = 'border-left:3px solid #a78bfa;padding:8px 10px;font-size:11px;margin:6px 0;';
    card.innerHTML =
        '<div style="font-weight:bold;color:#a78bfa;">📋 Plan propuesto por la IA' +
        (modelName ? ' (' + escapeHtml(modelName) + ')' : '') +
        '</div>' +
        '<pre style="white-space:pre-wrap;font-size:10px;max-height:200px;overflow:auto;margin:6px 0;">' +
        escapeHtml(planText) +
        '</pre>' +
        '<div style="display:flex;gap:6px;margin-top:4px;">' +
        '<button id="plan-approve-btn" style="background:#16a34a;color:#fff;border:none;padding:5px 12px;border-radius:4px;font-size:10px;cursor:pointer;font-weight:bold;">✅ Aprobar y ejecutar</button>' +
        '<button id="plan-discard-btn" style="background:transparent;color:#f87171;border:1px solid #f87171;padding:5px 12px;border-radius:4px;font-size:10px;cursor:pointer;">❌ Descartar</button>' +
        '</div>';
    messagesDiv.appendChild(card);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;

    const approveBtn = card.querySelector('#plan-approve-btn');
    const discardBtn = card.querySelector('#plan-discard-btn');
    if (approveBtn) {
        approveBtn.addEventListener('click', function () {
            vscode.postMessage({ type: 'approvePlan', plan: planText, model: modelName, tabId: tabId });
            card.remove();
        });
    }
    if (discardBtn) {
        discardBtn.addEventListener('click', function () {
            card.remove();
        });
    }
}

/** Fase 4a: serialize current tabs and persist them in the extension host */
function persistChatHistory() {
    try {
        // La pestaña activa vive en el DOM: sin este snapshot se persistía el
        // HTML viejo (la respuesta recién terminada se perdía al recargar).
        if (typeof saveCurrentTabState === 'function') saveCurrentTabState();
        const serializable = _subTabs.map(function (t) {
            return {
                id: t.id,
                title: t.title || '',
                model: t.model || '',
                messagesHtml: t.messagesHtml || '',
                rawText: t.rawText || ''
            };
        });
        vscode.postMessage({ type: 'saveChatHistory', tabs: serializable });
    } catch (e) {}
}

/** Fase 4a: restore persisted tabs from the extension host */
function restoreChatHistory(tabs) {
    if (!Array.isArray(tabs) || tabs.length === 0) return;
    try {
        const restored = tabs
            .filter(function (t) {
                return t && t.id && t.messagesHtml;
            })
            .map(function (t) {
                return {
                    id: String(t.id),
                    title: t.title || 'Chat',
                    model: t.model || '',
                    messagesHtml: String(t.messagesHtml),
                    rawText: t.rawText || '',
                    isGenerating: false
                };
            });
        if (restored.length === 0) return;
        _subTabs = restored;
        _subTabCounter = restored.length;
        _activeTabId = restored[0].id;

        const firstTab = restored[0];
        if (messagesDiv) {
            messagesDiv.innerHTML = firstTab.messagesHtml;
            // Un cierre durante el stream pudo persistir data-streaming="true".
            messagesDiv.querySelectorAll('.msg.bot[data-streaming]').forEach(function (el) {
                el.removeAttribute('data-streaming');
            });
        }
        // Wave 019: una pestaña persistida puede apuntar a un modelo que ya no
        // está habilitado (p. ej. bloqueado tras un 404). Si el catálogo ya
        // llegó, se reconcilia antes de restaurar para no reactivar el id muerto.
        const availableModels = _enabledModelsCache.map(cleanModelName).filter(Boolean);
        const preferredModel = firstTab.model || '';
        currentActiveModel =
            availableModels.length === 0
                ? preferredModel
                : availableModels.indexOf(preferredModel) >= 0
                  ? preferredModel
                  : availableModels[0];
        _subTabs.forEach(function (t) {
            if (availableModels.length > 0 && availableModels.indexOf(t.model) === -1) {
                t.model = currentActiveModel;
            }
        });
        refreshModelProviderBadge(); // wave 014: badge sigue al modelo restaurado
        currentBotRawText = firstTab.rawText || '';
        currentBotMsgDiv = null;

        if (activeModelName) {
            activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
        }
        // innerHTML no conserva los listeners: re-enganchar copiar, rutas y
        // bloques de código para que el historial restaurado sea interactivo.
        if (messagesDiv) {
            if (typeof attachCodeBlockActions === 'function') attachCodeBlockActions(messagesDiv);
            if (typeof attachFileClickHandlers === 'function') attachFileClickHandlers(messagesDiv);
        }
        renderSubTabs();
        renderPopoverLists();
        updateTokenCounter();
    } catch (e) {}
}

function getActiveBotMsgDiv(tabId) {
    const targetTabId = tabId || _activeTabId;
    if (targetTabId === _activeTabId) {
        if (currentBotMsgDiv && document.body.contains(currentBotMsgDiv)) {
            return currentBotMsgDiv;
        }
        const msgDiv = document.getElementById('messages');
        if (msgDiv) {
            let found = msgDiv.querySelector('.msg.bot[data-streaming="true"]');
            if (!found) {
                const botMsgs = msgDiv.querySelectorAll('.msg.bot');
                if (botMsgs.length > 0) found = botMsgs[botMsgs.length - 1];
            }
            if (found) {
                currentBotMsgDiv = found;
                return found;
            }
        }
    }
    return null;
}

function updateBotMessageDisplay(div, fullText, modelName, isStreaming, syncGlobal) {
    if (!div) return;
    // Los renders de pestañas en segundo plano NO deben pisar el acumulador
    // global de la pestaña activa.
    if (syncGlobal !== false) currentBotRawText = fullText;

    const activeModel = modelName || (modelSelect ? modelSelect.value : 'model');
    const modelTagHtml = '<div class="model-tag">🏷️ ' + escapeHtml(activeModel) + '</div>';

    // Wave 015: razonamiento y respuesta son burbujas distintas. El host
    // envuelve reasoning_content/thinking en <think>…</think>; aquí se extrae
    // a un bloque colapsable y el resto queda como respuesta visible.
    const split = splitThinkingBlocks(fullText);
    const thinking = split.thinking;
    const answer = split.answer;

    if (!split.hasThinking) {
        div.innerHTML =
            modelTagHtml + '<div class="answer-content">' + formatMarkdown(fullText) + '</div>';
        attachCodeBlockActions(div);
        attachFileClickHandlers(div);
        return;
    }

    // Conserva el estado del toggle y el scroll entre re-renderizados del stream
    const prevDetails = div.querySelector('details.think-box');
    const wasOpen = Boolean(prevDetails && prevDetails.open);
    const prevScroll = prevDetails
        ? (prevDetails.querySelector('.think-content') || {}).scrollTop || 0
        : 0;
    const openAttr = wasOpen ? ' open' : '';
    const label = isStreaming
        ? '💭 Pensamiento (razonando…)'
        : '💭 Pensamiento · ' + thinking.length.toLocaleString() + ' caracteres';

    div.innerHTML =
        modelTagHtml +
        '<details class="think-box"' +
        openAttr +
        '>' +
        '<summary><span class="think-label">' +
        label +
        '</span><span class="think-toggle">' +
        (wasOpen ? 'Ocultar' : 'Mostrar') +
        '</span></summary>' +
        '<div class="think-content">' +
        formatMarkdown(thinking) +
        '</div>' +
        '</details>' +
        (answer ? '<div class="answer-content">' + formatMarkdown(answer) + '</div>' : '');

    const details = div.querySelector('details.think-box');
    if (details) {
        const thinkContent = details.querySelector('.think-content');
        if (thinkContent && prevScroll) thinkContent.scrollTop = prevScroll;
        details.addEventListener('toggle', function () {
            const toggle = details.querySelector('.think-toggle');
            if (toggle) toggle.textContent = details.open ? 'Ocultar' : 'Mostrar';
        });
    }
    attachCodeBlockActions(div);
    attachFileClickHandlers(div);
}

/**
 * Coalesce de renders durante el stream: sin esto cada token re-parsea todo
 * el markdown acumulado (O(n²) en respuestas largas). 50ms mantiene la
 * sensación de streaming sin bloquear el webview.
 */
let _pendingStreamRender = null;
let _pendingStreamRenderTimer = null;

function scheduleStreamRender(div, text, modelName) {
    _pendingStreamRender = { div, text, modelName };
    if (_pendingStreamRenderTimer) return;
    _pendingStreamRenderTimer = setTimeout(function () {
        _pendingStreamRenderTimer = null;
        const pending = _pendingStreamRender;
        _pendingStreamRender = null;
        if (!pending || !pending.div) return;
        if (!document.body.contains(pending.div)) return;
        if (!pending.div.hasAttribute('data-streaming')) return;
        updateBotMessageDisplay(pending.div, pending.text, pending.modelName, true);
    }, 50);
}

/**
 * Coalesce de renders para pestañas EN SEGUNDO PLANO: el tab activo no está
 * en el DOM, así que se re-renderiza su HTML guardado cada 50ms en vez de
 * parsear markdown en cada token.
 */
const _pendingTabRenders = {};

function scheduleTabStreamRender(tab, modelName) {
    if (!tab || !tab.id || !tab.isGenerating) return;
    if (_pendingTabRenders[tab.id]) return;
    _pendingTabRenders[tab.id] = setTimeout(function () {
        delete _pendingTabRenders[tab.id];
        if (!tab.isGenerating) return;
        const tempContainer = document.createElement('div');
        tempContainer.innerHTML = tab.messagesHtml || '';
        let botDiv = tempContainer.querySelector('.msg.bot[data-streaming="true"]');
        if (!botDiv) {
            const botMsgs = tempContainer.querySelectorAll('.msg.bot');
            if (botMsgs.length > 0) botDiv = botMsgs[botMsgs.length - 1];
        }
        if (!botDiv) return;
        updateBotMessageDisplay(botDiv, tab.rawText, modelName || tab.model, true, false);
        tab.messagesHtml = tempContainer.innerHTML;
    }, 50);
}

function updateTokenCounter() {
    if (!messagesDiv || !tokenCounter) return;
    let totalChars = 0;
    messagesDiv.querySelectorAll('.msg').forEach((m) => (totalChars += m.textContent.length));
    const totalEstTokens = Math.ceil(totalChars / 4);

    const currentModel = currentActiveModel || '';
    const maxTokens = getModelMaxContext(currentModel);

    tokenCounter.textContent =
        '🔢 Tokens: ' + totalEstTokens.toLocaleString() + ' / ' + maxTokens.toLocaleString();
    tokenCounter.style.color = totalEstTokens > maxTokens * 0.8 ? '#ff6b6b' : 'inherit';
}
