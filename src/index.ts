// Quick Plugin Switcher for SiYuan — port of the Obsidian plugin by 3C0D.
import {Plugin, getFrontend} from "siyuan";
import {applyDelayedStart, registerToggleCommand} from "./actions.ts";
import {QPS_ICONS} from "./icons.ts";
import {loadSettings, saveSettings} from "./storage.ts";
import {openSettingsPage} from "./settings-page.ts";
import {SwitcherDialog} from "./switcher.ts";
import type {IQPSSettings} from "./types.ts";

export const PLUGIN_VERSION = "1.0.0";

export default class QuickPluginSwitcher extends Plugin {
    settings!: IQPSSettings;
    isDesktopLike = true;
    private delayedTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private registeredToggleCommands = new Set<string>();
    private delayedStartApplied = false;

    async onload(): Promise<void> {
        this.settings = await loadSettings(this);
        const frontend = getFrontend();
        this.isDesktopLike = frontend === "desktop" || frontend === "desktop-window" || frontend === "browser-desktop";

        this.addIcons(QPS_ICONS);

        if (frontend !== "desktop-window") {
            // On mobile the icon is placed into the plugin section of the
            // top bar menu, giving mobile users an entry point too.
            this.addTopBar({
                icon: "iconQPS",
                title: this.t("title"),
                callback: () => this.openSwitcher()
            });
        }

        this.addCommand({
            langKey: "openSwitcher",
            callback: () => this.openSwitcher()
        });

        // Per-plugin toggle commands (the original "commandified" feature).
        // Display names are known once stored by the switcher dialog.
        for (const [name, entry] of Object.entries(this.settings.installed)) {
            if (entry.commandified && entry.displayName) {
                this.registerToggleCommandOnce(name, entry.displayName);
            }
        }
    }

    async onLayoutReady(): Promise<void> {
        // Startup handling of delayed plugins (unload now, re-enable after N s).
        if (this.delayedStartApplied) return;
        this.delayedStartApplied = true;
        await applyDelayedStart(this);
    }

    async onunload(): Promise<void> {
        for (const timer of this.delayedTimers.values()) {
            clearTimeout(timer);
        }
        this.delayedTimers.clear();
        await saveSettings(this, this.settings);
    }

    /** Translates an i18n key with ${param} substitution; returns the key itself when missing. */
    t(key: string, params?: Record<string, string | number>): string {
        let text = this.i18n[key];
        if (typeof text !== "string") return key;
        if (params) {
            for (const [name, value] of Object.entries(params)) {
                text = text.split(`\${${name}}`).join(String(value));
            }
        }
        return text;
    }

    versionText(): string {
        return PLUGIN_VERSION;
    }

    openSwitcher(): void {
        new SwitcherDialog(this);
    }

    openSetting(): void {
        if (!this.setting) {
            openSettingsPage(this);
        } else {
            this.setting.open(this.displayName || this.name);
        }
    }

    /** Registers a "toggle plugin X" command once per session. */
    registerToggleCommandOnce(name: string, displayName: string): void {
        if (this.registeredToggleCommands.has(name)) return;
        this.registeredToggleCommands.add(name);
        registerToggleCommand(this, name, displayName);
    }

    scheduleDelayedEnable(name: string, milliseconds: number): void {
        this.cancelDelayedTimer(name);
        const timer = setTimeout(async () => {
            this.delayedTimers.delete(name);
            const {setPetalEnabled} = await import("./api.ts");
            await setPetalEnabled(name, true);
        }, milliseconds);
        this.delayedTimers.set(name, timer);
    }

    cancelDelayedTimer(name: string): void {
        const timer = this.delayedTimers.get(name);
        if (timer) {
            clearTimeout(timer);
            this.delayedTimers.delete(name);
        }
    }
}
