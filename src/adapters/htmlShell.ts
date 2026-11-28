/**
 * Giskard Assistant VSCode Extension — Adapter: HTML Shell & CSS Styling
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import { loadTranslations } from '../core/i18n';
import { serializeProviderCatalog } from '../core/providerCatalog';

export function getHtmlForWebview(extensionUri: vscode.Uri, webview: vscode.Webview): string {
    const markedUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'marked.min.js'));
    const highlightUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'highlight.min.js'));
    const chatUtilsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatUtils.js'));
    const chatToolParserUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatToolParser.js')
    );
    const chatToolsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatTools.js'));
    const chatMarkdownUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatMarkdown.js')
    );
    const chatStateUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatState.js'));
    const chatToolFollowUpUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatToolFollowUp.js')
    );
    const chatModelPickerUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatModelPicker.js')
    );
    const chatTabsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatTabs.js'));
    const chatMessagesUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatMessages.js')
    );
    const connectionsViewUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'connectionsView.js')
    );
    const mcpViewUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'mcpView.js'));
    const chatRouterUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatRouter.js'));
    const chatStreamHandlersUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatStreamHandlers.js')
    );
    const chatToolResultsUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatToolResults.js')
    );
    const chatViewUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatView.js'));
    const chatPermissionsUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'media', 'chatPermissions.js')
    );

    const i18n = loadTranslations(extensionUri) as Record<string, Record<string, string>>;

    return `<!DOCTYPE html>
<html lang="en" style="height: 100%;">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${webview.cspSource}; connect-src 'none';">
    <style>
        html, body { height: 100%; margin: 0; padding: 0; box-sizing: border-box; overflow: hidden; font-family: var(--vscode-font-family); color: var(--vscode-editor-foreground); background: transparent; }
        .chat-container { display: flex; flex-direction: column; height: 100%; padding: 8px; box-sizing: border-box; position: relative; }
        .header { display: flex; gap: 6px; margin-bottom: 6px; align-items: center; flex-shrink: 0; }
        .status-bar { display: flex; justify-content: space-between; align-items: center; font-size: 10px; opacity: 0.8; margin-bottom: 6px; padding: 2px 4px; background: var(--vscode-editor-inactiveSelectionBackground); border-radius: 4px; }
        .offline-badge { display: none; font-size: 9px; font-weight: bold; background: rgba(251,146,60,0.2); color: #fb923c; border: 1px solid rgba(251,146,60,0.4); padding: 1px 5px; border-radius: 3px; }
        .offline-badge.visible { display: inline-block; }
        select, button, input, textarea { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 5px; border-radius: 4px; font-size: 11px; }
        select { flex: 1; }
        .messages { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; padding-right: 4px; }
        .msg { padding: 8px 12px; border-radius: 8px; font-size: 11px; word-break: break-word; line-height: 1.5; }
        .msg.user { background: var(--user-msg-bg); color: #ffffff; align-self: flex-end; white-space: pre-wrap; }
        .msg.bot { background: var(--bot-msg-bg); align-self: flex-start; width: 96%; box-sizing: border-box; }
        .msg.error { background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.4); color: #fca5a5; align-self: flex-start; width: 96%; font-family: monospace; font-size: 10px; white-space: pre-wrap; }
        .msg.context-block { background: rgba(56,189,248,0.08); border: 1px dashed rgba(56,189,248,0.35); align-self: flex-start; width: 96%; font-size: 10px; }
        .model-tag { display: inline-block; font-size: 9px; font-weight: bold; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); padding: 2px 6px; border-radius: 4px; margin-bottom: 6px; }
        details.think-box { background: var(--think-box-bg); border: 1px dashed var(--vscode-input-border); border-radius: 6px; padding: 6px 8px; margin-bottom: 8px; font-size: 10px; }
        details.think-box summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; font-weight: bold; opacity: 0.85; user-select: none; list-style: none; }
        details.think-box summary::-webkit-details-marker { display: none; }
        details.think-box summary:hover { opacity: 1; }
        details.think-box .think-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        details.think-box .think-toggle { flex: 0 0 auto; font-weight: normal; font-size: 9px; padding: 1px 7px; border: 1px solid var(--vscode-input-border, #374151); border-radius: 10px; opacity: 0.9; }
        details.think-box[open] .think-toggle { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border-color: transparent; }
        .think-content { font-style: italic; opacity: 0.85; border-left: 2px solid var(--vscode-button-background); padding: 4px 8px; margin-top: 6px; font-size: 10px; line-height: 1.5; max-height: 200px; overflow-y: auto; word-break: break-word; }
        .code-block-wrapper { position: relative; margin: 8px 0; }
        .code-actions { display: flex; gap: 4px; position: absolute; top: 6px; right: 6px; opacity: 0; transition: opacity 0.15s; }
        .code-block-wrapper:hover .code-actions { opacity: 1; }
        .code-action-btn { font-size: 9px; padding: 2px 6px; background: var(--vscode-button-secondaryBackground, rgba(255,255,255,0.1)); color: var(--vscode-button-secondaryForeground, #fff); border: 1px solid var(--vscode-input-border); border-radius: 3px; cursor: pointer; font-weight: bold; }
        /* Acciones del agente: botones sobrios, alineados con el tema de VS Code. */
        .giskard-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; font-family: var(--vscode-font-family); font-size: 11px; line-height: 1.4; padding: 4px 10px; border-radius: 2px; border: 1px solid transparent; cursor: pointer; white-space: nowrap; }
        .giskard-btn:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
        .giskard-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
        .giskard-btn:disabled { opacity: 0.55; cursor: default; }
        .giskard-btn-primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border-color: var(--vscode-button-border, transparent); }
        .giskard-btn-primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
        .giskard-btn-secondary { background: var(--vscode-button-secondaryBackground, transparent); color: var(--vscode-button-secondaryForeground, var(--vscode-foreground)); border-color: var(--vscode-input-border); }
        .giskard-btn-secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground, rgba(255,255,255,0.06)); }
        .giskard-btn-quiet { background: transparent; color: var(--vscode-foreground); border-color: transparent; }
        .giskard-btn-quiet:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground, rgba(255,255,255,0.06)); }
        .giskard-btn-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
        .giskard-card { border: 1px solid var(--vscode-input-border); border-left: 2px solid var(--vscode-focusBorder); background: var(--vscode-editor-inactiveSelectionBackground); border-radius: 3px; padding: 8px 10px; font-size: 11px; margin: 6px 0; }
        .giskard-card-title { font-weight: 600; font-size: 11px; margin-bottom: 4px; color: var(--vscode-foreground); }
        .giskard-card-body { opacity: 0.92; line-height: 1.5; }
        .giskard-card pre { background: var(--vscode-editor-background); border: 1px solid var(--vscode-input-border); border-radius: 3px; padding: 6px 8px; margin: 6px 0; max-height: 200px; overflow: auto; white-space: pre-wrap; font-family: var(--vscode-editor-font-family, monospace); font-size: 10px; }
        details.code-box { border: 1px solid var(--vscode-input-border); border-radius: 4px; margin: 8px 0; overflow: hidden; }
        .code-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; background: var(--vscode-editor-inactiveSelectionBackground); padding: 4px 8px; border-bottom: 1px solid var(--vscode-input-border); font-size: 10px; cursor: pointer; user-select: none; }
        .code-toolbar-actions { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
        .code-lang { color: var(--vscode-descriptionForeground); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .code-lang-shell { color: var(--vscode-textLink-foreground); }
        .giskard-code-btn { font-size: 9px; padding: 2px 7px; }
        .giskard-path-input { font-size: 10px; padding: 2px 6px; width: 150px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 2px; }
        .apply-last-code-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--vscode-input-border); }        .apply-last-code-hint { font-size: 10px; font-family: var(--vscode-editor-font-family, monospace); padding: 1px 7px; border-radius: 3px; background: var(--vscode-badge-background, rgba(255,255,255,0.12)); color: var(--vscode-badge-foreground, inherit); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }
        /* Wave 039: jump-to-bottom — flota sobre el composer, aparece al scrollear arriba. */
        .jump-to-bottom { display: none; position: fixed; right: 18px; bottom: 120px; z-index: 30; width: 30px; height: 30px; border-radius: 15px; font-size: 14px; line-height: 1; padding: 0; justify-content: center; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 1px solid var(--vscode-button-border, transparent); box-shadow: 0 2px 8px rgba(0,0,0,0.35); }
        .jump-to-bottom.visible { display: inline-flex; align-items: center; }
        /* Wave 027: la capa de ACCIONES dentro de un mensaje del bot ancla su
           superficie a editor-background — nunca comparte variable con el
           fondo del mensaje (inactiveSelection ≈ secondaryBackground en
           múltiples temas disolvía los botones). Scope: solo .msg.bot. */
        .msg.bot .giskard-btn-secondary { background: var(--vscode-editor-background); }
        .msg.bot .giskard-btn-quiet { background: var(--vscode-editor-background); border-color: transparent; }
        .msg-copy-btn { margin-top: 6px; font-size: 10px; }
        .file-link { color: #38bdf8; cursor: pointer; text-decoration: underline; font-family: monospace; font-size: 10px; }
        :root { --user-font-color: #f8fafc; --user-header-color: #ffffff; --user-header-border: rgba(255,255,255,0.15); --user-msg-bg: var(--vscode-button-background); --bot-msg-bg: var(--vscode-editor-inactiveSelectionBackground); --think-box-bg: rgba(0,0,0,0.25); }
        .answer-content { font-size: 11px; line-height: 1.6; word-break: break-word; margin-top: 4px; color: var(--user-font-color); }
        .answer-content p { margin: 6px 0; }
        .answer-content h1, .answer-content h2, .answer-content h3, .answer-content h4 { color: var(--user-header-color); font-weight: bold; margin: 12px 0 6px 0; border-bottom: 1px solid var(--user-header-border); padding-bottom: 3px; }
        .answer-content h1 { font-size: 14px; } .answer-content h2 { font-size: 13px; } .answer-content h3 { font-size: 12px; }
        .answer-content pre { background: var(--vscode-editor-background); border: 1px solid var(--vscode-input-border); border-radius: 6px; padding: 10px; overflow: auto; margin: 0; font-family: var(--vscode-editor-font-family, monospace); white-space: pre; word-break: normal; }
        .answer-content code { background: rgba(255,255,255,0.08); color: #f8fafc; padding: 2px 5px; border-radius: 4px; font-family: var(--vscode-editor-font-family, monospace); font-size: 10.5px; }
        .answer-content pre code { background: transparent; padding: 0; color: inherit; }
        .answer-content table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 10.5px; }
        .answer-content th, .answer-content td { border: 1px solid var(--vscode-input-border); padding: 6px 10px; text-align: left; }
        .answer-content th { background: rgba(255,255,255,0.06); color: var(--user-header-color); font-weight: bold; }
        .answer-content tr:nth-child(even) { background: rgba(255,255,255,0.03); }
        .answer-content ul, .answer-content ol { margin: 6px 0; padding-left: 20px; }
        .answer-content li { margin: 3px 0; }
        .answer-content blockquote { border-left: 3px solid var(--user-header-color); margin: 8px 0; padding-left: 10px; opacity: 0.9; font-style: italic; }
        .markdown-alert { padding: 6px 10px; margin: 8px 0; border-left: 3px solid; border-radius: 4px; font-size: 10.5px; background: rgba(0,0,0,0.2); }
        .markdown-alert-title { font-weight: bold; margin-bottom: 3px; display: flex; align-items: center; gap: 4px; }
        .markdown-alert-note { border-color: #38bdf8; background: rgba(56,189,248,0.08); }
        .markdown-alert-note .markdown-alert-title { color: #38bdf8; }
        .markdown-alert-tip { border-color: #34d399; background: rgba(52,211,153,0.08); }
        .markdown-alert-tip .markdown-alert-title { color: #34d399; }
        .markdown-alert-important { border-color: #c084fc; background: rgba(192,132,252,0.08); }
        .markdown-alert-important .markdown-alert-title { color: #c084fc; }
        .markdown-alert-warning { border-color: #fbbf24; background: rgba(251,191,36,0.08); }
        .markdown-alert-warning .markdown-alert-title { color: #fbbf24; }
        .markdown-alert-caution { border-color: #f87171; background: rgba(248,113,113,0.08); }
        .markdown-alert-caution .markdown-alert-title { color: #f87171; }
        .tab-nav { display: flex; gap: 4px; border-bottom: 1px solid var(--vscode-input-border); margin-bottom: 8px; padding-bottom: 4px; }
        .tab-btn { flex: 1; background: transparent; border: none; padding: 6px 4px; font-size: 10px; font-weight: bold; cursor: pointer; opacity: 0.6; border-radius: 4px; color: var(--vscode-foreground); }
        .tab-btn.active { opacity: 1; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
        .tab-content { display: none !important; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
        .tab-content.active { display: flex !important; }
        .filter-tag { font-size: 8px; font-weight: bold; padding: 1px 4px; border-radius: 3px; flex-shrink: 0; }
        .filter-tag.ollama { background: rgba(56,189,248,0.2); color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); }
        .cmd-badge { display: inline-flex; align-items: center; gap: 4px; font-size: 9px; background: rgba(255,255,255,0.08); border: 1px solid var(--vscode-input-border); padding: 1px 5px; border-radius: 4px; }
        .cmd-badge button { background: transparent; border: none; color: #f87171; font-weight: bold; cursor: pointer; padding: 0 2px; }
        .input-box { flex-shrink: 0; display: flex; flex-direction: column; gap: 6px; background: transparent; position: relative; }
        textarea { resize: none; width: 100%; box-sizing: border-box; }
        .toolbar { display: flex; justify-content: space-between; align-items: center; font-size: 11px; }
        .menu-dropdown { position: absolute; bottom: 35px; left: 0; background: var(--vscode-menu-background); border: 1px solid var(--vscode-menu-border); border-radius: 6px; display: none; flex-direction: column; z-index: 100; box-shadow: 0 4px 12px rgba(0,0,0,0.5); width: 220px; }
        .menu-item { padding: 6px 10px; cursor: pointer; display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--vscode-menu-foreground); }
        .menu-item:hover { background: var(--vscode-menu-selectionBackground); color: var(--vscode-menu-selectionForeground); }
        .btn-add, .btn-compress, .btn-clear { background: transparent; border: 1px solid var(--vscode-input-border); cursor: pointer; padding: 4px 6px; border-radius: 4px; font-size: 10px; }
        .btn-clear { color: #f87171; border-color: rgba(248,113,113,0.4); }
        .btn-send { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; cursor: pointer; padding: 5px 12px; font-weight: bold; }
        .btn-settings { background: transparent; border: none; cursor: pointer; font-size: 14px; padding: 2px 4px; }
        /* Wave 065: tuerca de permisos del agente */
        .perm-panel { display: none; position: absolute; top: 40px; right: 8px; z-index: 150; width: 300px; max-width: calc(100% - 16px); background: var(--vscode-menu-background); border: 1px solid var(--vscode-menu-border); border-radius: 6px; padding: 10px; box-shadow: 0 4px 16px rgba(0,0,0,0.45); font-size: 11px; flex-direction: column; gap: 8px; }
        .perm-panel.open { display: flex; }
        .perm-panel .perm-title { font-weight: 600; }
        .perm-panel label { display: flex; flex-direction: column; gap: 4px; }
        .perm-panel .perm-row { flex-direction: row; align-items: center; gap: 6px; }
        .perm-panel textarea, .perm-panel input[type="number"] { width: 100%; box-sizing: border-box; resize: vertical; }
        .perm-panel .perm-warning { color: #f59e0b; font-size: 10px; line-height: 1.4; min-height: 0; }
        .perm-panel .perm-status { color: #4ade80; font-size: 10px; line-height: 1.4; min-height: 14px; }
        .perm-panel .perm-status.error { color: #f87171; }
        .perm-panel .perm-hint { opacity: 0.75; font-size: 10px; line-height: 1.4; }
        .modal { display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 200; justify-content: center; align-items: center; }
        .modal-card { background: var(--vscode-editor-background); border: 1px solid var(--vscode-input-border); padding: 14px; border-radius: 8px; width: 94%; max-width: 520px; max-height: 88vh; resize: both; overflow: auto; min-width: 280px; min-height: 320px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 8px 32px rgba(0,0,0,0.7); }
        .modal-card h4 { margin: 0; font-size: 12px; }
        .field { display: flex; flex-direction: column; gap: 3px; font-size: 10px; }
        .model-picker-wrapper {
            position: relative;
            display: inline-block;
        }
        .model-picker-btn {
            display: flex;
            align-items: center;
            gap: 4px;
            background: var(--vscode-input-background, #1e293b);
            color: #38bdf8;
            border: 1px solid var(--vscode-input-border, #334155);
            border-radius: 4px;
            padding: 4px 8px;
            font-size: 10px;
            font-weight: 600;
            cursor: pointer;
            outline: none;
            transition: all 0.2s ease;
        }
        .model-picker-btn:hover {
            border-color: #38bdf8;
        }
        .model-popover-card {
            display: none;
            position: absolute;
            bottom: calc(100% + 8px);
            left: 0;
            width: 290px;
            max-height: 380px;
            background: var(--vscode-editor-background, #111827);
            border: 1px solid var(--vscode-input-border, #374151);
            border-radius: 8px;
            box-shadow: 0 -10px 30px rgba(0,0,0,0.8);
            z-index: 999;
            padding: 8px;
            flex-direction: column;
            gap: 6px;
            user-select: none;
        }
        .model-popover-card.open {
            display: flex;
        }
        .popover-search-row {
            display: flex;
            align-items: center;
            gap: 6px;
            padding-bottom: 6px;
            border-bottom: 1px solid var(--vscode-input-border, #1f2937);
        }
        .popover-search-row input {
            flex: 1;
            background: var(--vscode-input-background, #1f2937);
            color: var(--vscode-input-foreground, #f9fafb);
            border: 1px solid var(--vscode-input-border, #374151);
            border-radius: 4px;
            padding: 4px 8px;
            font-size: 11px;
            outline: none;
        }
        .popover-gear-btn {
            background: transparent;
            border: none;
            color: #9ca3af;
            cursor: pointer;
            font-size: 13px;
        }
        .popover-gear-btn:hover {
            color: #ffffff;
        }
        .popover-model-list {
            display: flex;
            flex-direction: column;
            gap: 2px;
            max-height: 300px;
            overflow-y: auto;
            padding-right: 2px;
        }
        .popover-model-list::-webkit-scrollbar {
            width: 6px;
        }
        .popover-model-list::-webkit-scrollbar-track {
            background: rgba(0, 0, 0, 0.2);
            border-radius: 3px;
        }
        .popover-model-list::-webkit-scrollbar-thumb {
            background: rgba(56, 189, 248, 0.4);
            border-radius: 3px;
        }
        .popover-model-list::-webkit-scrollbar-thumb:hover {
            background: rgba(56, 189, 248, 0.8);
        }
        .popover-model-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 6px 8px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 11px;
            color: var(--vscode-foreground, #e5e7eb);
            transition: background 0.15s ease;
        }
        .popover-model-item:hover {
            background: rgba(56, 189, 248, 0.15);
        }
        .popover-model-item.selected {
            background: rgba(56, 189, 248, 0.25);
            color: #38bdf8;
            font-weight: bold;
        }
        .popover-model-badge {
            font-size: 9px;
            color: #9ca3af;
        }
        .popover-accordion-header {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 8px;
            background: var(--vscode-input-background, #1f2937);
            border-radius: 4px;
            cursor: pointer;
            font-size: 11px;
            font-weight: 600;
            color: #9ca3af;
            margin-top: 4px;
        }
        .popover-accordion-header:hover {
            color: #ffffff;
        }
        .popover-accordion-content {
            display: none;
            flex-direction: column;
            gap: 2px;
            margin-top: 4px;
            max-height: 120px;
            overflow-y: auto;
        }
        .sub-tab-bar {
            display: flex;
            align-items: center;
            gap: 4px;
            overflow-x: auto;
            flex: 1;
            padding-bottom: 2px;
        }
        .sub-tab-item {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 3px 8px;
            font-size: 10.5px;
            font-weight: 500;
            color: var(--vscode-descriptionForeground, #9ca3af);
            background: rgba(255,255,255,0.04);
            border: 1px solid rgba(255,255,255,0.1);
            border-radius: 4px;
            cursor: pointer;
            user-select: none;
            transition: all 0.15s ease;
            white-space: nowrap;
        }
        .sub-tab-item:hover {
            color: var(--vscode-foreground, #e5e7eb);
            background: rgba(255,255,255,0.08);
        }
        .sub-tab-item.active {
            color: #38bdf8;
            background: rgba(56, 189, 248, 0.12);
            border-color: rgba(56, 189, 248, 0.35);
            font-weight: bold;
        }
        .sub-tab-close-btn {
            font-size: 10px;
            opacity: 0.6;
            cursor: pointer;
            padding: 0 2px;
            margin-left: 2px;
        }
        .sub-tab-close-btn:hover {
            opacity: 1;
            color: #ef4444;
        }
        .btn-subtab-add {
            background: transparent;
            border: none;
            color: #38bdf8;
            font-size: 13px;
            cursor: pointer;
            padding: 2px 6px;
            display: flex;
            align-items: center;
            border-radius: 4px;
        }
        .btn-subtab-add:hover {
            background: rgba(56, 189, 248, 0.2);
        }
    </style>
</head>
<body>
    <div class="chat-container">
        <!-- Catálogo de proveedores (data block JSON, no ejecutable — compatible con CSP) -->
        <script type="application/json" id="provider-catalog">${JSON.stringify(serializeProviderCatalog())}</script>
        <div class="header">
            <div class="sub-tab-bar" id="sub-tab-bar">
                <!-- Dynamically rendered sub-tabs -->
            </div>
            <div style="display: flex; gap: 4px; align-items: center; flex-shrink: 0; margin-left: 6px;">
                <button class="btn-subtab-add" id="new-chat-btn" title="Nuevo Chat (Pestaña interna)">➕</button>
                <button class="btn-settings" id="perm-settings-btn" title="Permisos del agente" aria-label="Permisos del agente">⚙️</button>
                <button class="btn-clear" id="clear-ctx-btn" title="${i18n.status.clearContext}" aria-label="${i18n.status.clearContext}" style="background:transparent; border:none; cursor:pointer; font-size:13px; padding:2px 4px;">🗑️</button>
            </div>
        </div>

        <div class="status-bar">
            <span id="token-counter">${i18n.status.tokens}: 0</span>
            <span class="offline-badge" id="offline-badge">${i18n.status.offline}</span>
            <button class="btn-compress" id="compress-btn" title="${i18n.chat.compress}">${i18n.chat.compress}</button>
        </div>

        <!-- Wave 065: tuerca de permisos (sin abrir Settings) -->
        <div class="perm-panel" id="perm-panel" role="dialog" aria-label="Permisos del agente">
            <div class="perm-title">⚙️ Permisos del agente</div>
            <label class="perm-row">
                Tools
                <select id="perm-tool-mode">
                    <option value="ask">Preguntar (tarjeta)</option>
                    <option value="auto">Automático (sin tarjeta)</option>
                </select>
            </label>
            <label class="perm-row">
                <input type="checkbox" id="perm-sandbox">
                Solo dentro del workspace
            </label>
            <label>
                Timeout de la tarjeta (segundos, 0 = sin límite)
                <input type="number" id="perm-timeout" min="0" max="3600" step="5" value="0">
            </label>
            <label>
                Raíces extra permitidas (una por línea)
                <textarea id="perm-roots" rows="3" placeholder="/home/usuario/otro-proyecto"></textarea>
            </label>
            <div class="perm-hint">
                Las raíces extra se resuelven con realpath y no pueden ser rutas sensibles.
            </div>
            <div class="perm-warning" id="perm-trust-warning" hidden>
                ⛔ Workspace en <b>Restricted Mode</b>: las escrituras y la ejecución están
                bloqueadas hasta que confíes en la carpeta. Los permisos que guardes acá
                quedan forzados a los valores seguros.
            </div>
            <div class="giskard-btn-row" id="perm-trust-row" hidden>
                <button id="perm-trust" class="giskard-btn giskard-btn-secondary">Habilitar workspace</button>
            </div>
            <div class="perm-warning" id="perm-warning"></div>
            <div class="perm-status" id="perm-status" role="status" aria-live="polite"></div>
            <div class="giskard-btn-row">
                <button id="perm-save" class="giskard-btn giskard-btn-primary">Guardar</button>
                <button id="perm-close" class="giskard-btn giskard-btn-secondary">Cerrar</button>
            </div>
        </div>

        <button id="open-chat-panel" style="display:none" aria-hidden="true"></button><button id="focus-chat" style="display:none" aria-hidden="true"></button><div class="messages" id="messages"></div>

        <!-- Wave 039: jump-to-bottom (opencode-style) — visible al scrollear arriba -->
        <button id="jump-to-bottom" class="jump-to-bottom" title="Ir al final de la conversación" type="button">↓</button>

        <div class="input-box">
            <div class="menu-dropdown" id="context-menu">
                <div class="menu-item" id="ctx-mentions">@ Mentions (@file, @git)</div>
                <div class="menu-item" id="ctx-graphify">🕸️ Indexar Grafo LTM (Graphify)</div>
                <div class="menu-item" id="ctx-skills">🎯 Agent Skills (Habilidades)</div>
            </div>
            <textarea id="prompt" rows="2" placeholder="${i18n.chat.placeholder}"></textarea>
            <div class="toolbar">
                <button class="btn-add" id="add-ctx-btn">+ Context</button>

                <!-- OPilot Model Picker next to + Context -->
                <div class="model-picker-wrapper">
                    <button class="model-picker-btn" id="model-picker-btn" type="button">
                        <span id="active-model-name">🤖 Modelo</span>
                        <span style="font-size:9px;">▾</span>
                    </button>

                    <!-- OPilot Popover Popup Card -->
                    <div class="model-popover-card" id="model-popover-card">
                        <div class="popover-search-row">
                            <input type="text" id="popover-search-input" placeholder="🔍 Buscar modelo...">
                        </div>

                        <div class="popover-model-list" id="popover-model-list">
                            <!-- Populated with all active tree models -->
                        </div>
                    </div>
                </div>

                <button id="send-btn" class="btn-send">${i18n.chat.send}</button>
                <button id="stop-btn" class="btn-send" style="display: none; background: #ef4444; border-color: #ef4444; color: #ffffff;">${i18n.chat.stop}</button>
            </div>
        </div>
    </div>

    <script src="${markedUri}"></script><script src="${highlightUri}"></script>
    <script src="${chatUtilsUri}"></script>
    <script src="${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatJsonRepair.js'))}"></script><script src="${chatToolParserUri}"></script><script src="${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatMcpTool.js'))}"></script>
    <script src="${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatWebTools.js'))}"></script><script src="${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatToolApproval.js'))}"></script>
    <script src="${chatToolsUri}"></script><script src="${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'chatCheck.js'))}"></script>
    <script src="${chatMarkdownUri}"></script>
    <script src="${chatStateUri}"></script>
    <script src="${chatToolFollowUpUri}"></script>
    <script src="${chatModelPickerUri}"></script>
    <script src="${chatTabsUri}"></script>
    <script src="${chatMessagesUri}"></script>
    <script src="${connectionsViewUri}"></script>
    <script src="${mcpViewUri}"></script>
    <script src="${chatStreamHandlersUri}"></script>
    <script src="${chatToolResultsUri}"></script>
    <script src="${chatRouterUri}"></script>
    <script src="${chatViewUri}"></script>
    <script src="${chatPermissionsUri}"></script>
</body>
</html>`;
}
