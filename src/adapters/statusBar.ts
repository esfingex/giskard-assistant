/**
 * Giskard Assistant VSCode Extension — Adapter: Status Bar Heartbeat & Health Indicator
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import { ConnectionStore } from '../core/connectionStore';

export class GiskardStatusBar {
    private _item: vscode.StatusBarItem;
    private _tokensItem: vscode.StatusBarItem;
    private _lastText = '';
    private _sessionTokens = 0;

    constructor(private readonly store: ConnectionStore) {
        this._item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        this._item.command = 'giskard-assistant.openChat';
        this._tokensItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
        this._tokensItem.tooltip =
            'Tokens estimados acumulados en esta sesión de chat (prompt+respuesta). Click para reiniciar.';
        this._tokensItem.command = 'giskard-assistant.resetSessionTokens';
        this.updateStatus(true);
        this._item.show();
    }

    /** Wave 124: acumula tokens estimados de la sesión y refresca el badge. */
    public addSessionTokens(n: number) {
        if (n <= 0) return;
        this._sessionTokens += n;
        const tot = this._sessionTokens;
        this._tokensItem.text = `$(symbol-numeric) ${tot >= 1000 ? (tot / 1000).toFixed(1) + 'k' : tot} tok`;
        this._tokensItem.show();
    }

    public resetSessionTokens() {
        this._sessionTokens = 0;
        this._tokensItem.hide();
    }

    public updateStatus(online: boolean, activeModel?: string) {
        const active = this.store.getActive();
        const connName = active ? active.name : 'Local AI';
        const modelLabel = activeModel ? ` (${activeModel})` : '';

        if (online) {
            this._item.text = `$(pulse) Giskard: ${connName}${modelLabel}`;
            this._item.tooltip = `Giskard Assistant Online | Active Connection: ${connName} (${active?.url || 'http://localhost:3500'}). Click to open Chat.`;
            this._item.backgroundColor = undefined;
        } else {
            this._item.text = `$(warning) Giskard: Offline`;
            this._item.tooltip = `Giskard Assistant Offline | Failed to connect to ${connName}. Click to open Chat & re-check.`;
            this._item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        }
    }

    /** Show a transient agent activity message (reading files, executing tools, etc.) */
    public setActivity(text: string) {
        if (!this._lastText) this._lastText = this._item.text;
        this._item.text = `$(sync~spin) Giskard: ${text}`;
        this._item.tooltip = 'Giskard Assistant Agent Activity';
    }

    /** Restore the previous status text */
    public clearActivity() {
        if (this._lastText) {
            this._item.text = this._lastText;
            this._lastText = '';
            this.updateStatus(true);
        }
    }

    public dispose() {
        this._item.dispose();
    }
}

let _statusBarInstance: GiskardStatusBar | null = null;

export function registerStatusBarInstance(sb: GiskardStatusBar | null) {
    _statusBarInstance = sb;
}

export function setAgentActivity(text: string) {
    _statusBarInstance?.setActivity(text);
}

export function clearAgentActivity() {
    _statusBarInstance?.clearActivity();
}

/** Wave 124: acumular tokens estimados del turno (delegado a la instancia). */
export function addSessionTokens(n: number) {
    _statusBarInstance?.addSessionTokens(n);
}
