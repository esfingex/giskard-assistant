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
}
