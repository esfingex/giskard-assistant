/**
 * Giskard Assistant VSCode Extension — Module: Stream handlers del webview
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 026: extraido de chatRouter.js para volver bajo el size gate.
 * Lleva el ciclo de vida del mensaje del bot: streamStatus, streamToken,
 * streamComplete, streamAborted y streamError/settingsError. Mismo scope
 * global compartido entre scripts del webview; chatRouter delega.
 */

function handleStreamControlMessage(message) {
    switch (message.type) {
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
                // Wave 076: seguir el fondo salvo que el usuario haya subido.
                const isNearBottom = _autoFollowStream;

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
            // Wave 042: el follow-up salió bien — no queda nada pendiente y
            // los labels fallidos se rehabilitan (el proveedor respondió).
            _pendingFollowUpBatch = null;
            _failedFollowUpLabels = new Set();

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
                    updateBotMessageDisplay(
                        botDiv,
                        displayText,
                        message.model || targetTab.model,
                        false,
                        false
                    );
                    addMessageCopyButton(botDiv, stripThinking(displayText) || answerOnly);
                    targetTab.messagesHtml = tempContainer.innerHTML;
                }
            }

            // Wave 134: sopa de tags = tool call ininteligible, no una respuesta
            // final. Se re-pide UNA vez con el formato exacto; a la segunda, aviso.
            var malformedTool = !hadTools && !message.hostManaged && parsedAnswer.malformed === true;
            if (malformedTool && targetTabId === _activeTabId && !_userStoppedGeneration) {
                if (typeof retryMalformedToolCall === 'function') {
                    retryMalformedToolCall(message.model || currentActiveModel);
                }
                persistChatHistory();
                break;
            }

            // Fase 3b: model proposed a plan — show approve/discard UI, do NOT execute tools yet
            // Wave 013 — anti double-dispatch: si el agente host-side ya ejecutó
            // los tool calls (message.hostManaged), el webview NO debe
            // re-dispatcharlos (re-leía los mismos archivos y re-inyectaba el
            // prompt duplicado hasta agotar el contexto = muerte silenciosa).
            // Para flujos webview-side (remoto, backend local /llm/stream), el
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
            // Wave 070: si un flush de tools quedó diferido porque la pestaña
            // estaba generando, se re-dispara ahora que isGenerating=false.
            // Sin esto el loop de tools quedaba pegado en "Listando ...".
            if (_toolBatchDeferred && !_userStoppedGeneration && _readFilesBatch.length > 0) {
                _toolBatchDeferred = false;
                setTimeout(flushToolBatch, 300);
            }
            persistChatHistory();
            break;
        }

        case 'streamAborted': {
            const targetTabId = message.tabId || _activeTabId;
            const targetTab = _subTabs.find((t) => t.id === targetTabId);
            if (targetTab) targetTab.isGenerating = false;

            // Wave 042: abortar es decisión del usuario — el resultado
            // pendiente de la tool vuelve a la cola SIN reintento automático.
            if (_pendingFollowUpBatch && _pendingFollowUpBatch.length > 0) {
                for (const item of _pendingFollowUpBatch) {
                    recordToolResult(item.path || item.label, item.content);
                }
                _pendingFollowUpBatch = null;
                appendSystemMessage(
                    '🛑 Generación detenida: el resultado de la tool quedó en cola — enviá un mensaje para informarlo al modelo.',
                    '🛑'
                );
            }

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
                    updateBotMessageDisplay(
                        botDiv,
                        formattedErr,
                        message.model || targetTab.model,
                        false,
                        false
                    );
                    targetTab.messagesHtml = tempContainer.innerHTML;
                }
            }

            // Wave 042: si este error mató el auto-follow-up que iba a
            // informar el resultado de una tool aprobada, el resultado NO se
            // pierde: se re-encola y se re-intenta UNA sola vez por label
            // (el flag por-flush se resetea en cada envío: sin él el ciclo
            // aprobar→error→retry→error sería infinito — el loop del operador).
            if (_pendingFollowUpBatch && _pendingFollowUpBatch.length > 0) {
                for (const item of _pendingFollowUpBatch) {
                    recordToolResult(item.path || item.label, item.content);
                }
                const labels = _pendingFollowUpBatch.map((i) => i.path || i.label || '');
                const novel = labels.filter((l) => !_failedFollowUpLabels.has(l));
                const pendingCount = _pendingFollowUpBatch.length;
                _pendingFollowUpBatch = null;
                if (!_followUpRetried && novel.length > 0) {
                    _followUpRetried = true;
                    novel.forEach((l) => _failedFollowUpLabels.add(l));
                    appendSystemMessage(
                        '⚠️ El proveedor cortó la conexión antes de que el modelo pudiera leer el resultado de la tool (' +
                            pendingCount +
                            ' pendiente(s)). Reintento automático en 2.5s (1 intento).',
                        '🔌'
                    );
                    setTimeout(function () {
                        // Sin flag inventada: el reintento solo corre si aún
                        // hay resultado en cola (el usuario no lo consumió).
                        if (_readFilesBatch.length > 0) flushToolBatch();
                    }, 2500);
                } else {
                    appendSystemMessage(
                        '⚠️ Proveedor inestable tras la aprobación: el resultado de la tool (' +
                            pendingCount +
                            ') queda en cola para tu próximo envío (sin más reintentos automáticos).',
                        '🔌'
                    );
                }
            }
            break;
        }
    }
}
