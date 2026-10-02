// Core plugin-management actions (toggling, bulk enable/disable, delays,
// update discovery, install/uninstall). Ported from the Obsidian plugin's
// main.ts / modal_utils.ts / modal_components.ts logic.
import {showMessage} from "siyuan";
import {
    getBazaarPackages,
    getInstalledPackages,
    getUpdatedPackages,
    loadPetals,
    setPetalEnabled,
    uninstallPackage,
    updatePackage
} from "./api.ts";
import type {IBazaarPackage, IPluginRow} from "./types.ts";
import {
    installedEntry,
    isUpdateIgnored,
    pruneUninstalled,
    saveSettings
} from "./storage.ts";
import {compareVersions} from "./utils.ts";
import type QuickPluginSwitcher from "./index.ts";

/**
 * Enable/disable one plugin via the petal API. The kernel persists the state
 * and broadcasts a reload message, so every window applies it live.
 * Returns true on success. The switcher plugin itself cannot be toggled.
 */
export async function togglePlugin(plugin: QuickPluginSwitcher, name: string, enabled: boolean): Promise<boolean> {
    if (name === plugin.name) {
        showMessage(plugin.t("selfCannotDisable"), 3000, "error");
        return false;
    }
    const error = await setPetalEnabled(name, enabled);
    if (error) {
        showMessage(error, 3500, "error");
        return false;
    }
    const entry = installedEntry(plugin.settings, name);
    entry.enabled = enabled;
    if (enabled) {
        entry.switched++;
        plugin.cancelDelayedTimer(name);
    }
    await saveSettings(plugin, plugin.settings);
    return true;
}

export async function disableAllPlugins(plugin: QuickPluginSwitcher): Promise<void> {
    const {settings} = plugin;
    settings.wasEnabled = [];
    for (const name of Object.keys(settings.installed)) {
        if (name === plugin.name) continue;
        if (!settings.installed[name].enabled) continue;
        settings.wasEnabled.push(name);
        await setPetalEnabled(name, false);
        settings.installed[name].enabled = false;
    }
    await saveSettings(plugin, settings);
    showMessage(plugin.t("allDisabled"), 2500);
}

export async function reEnablePlugins(plugin: QuickPluginSwitcher): Promise<void> {
    const {settings} = plugin;
    for (const name of settings.wasEnabled) {
        if (!settings.installed[name]) continue;
        const error = await setPetalEnabled(name, true);
        if (!error) {
            settings.installed[name].enabled = true;
            settings.installed[name].switched++;
        }
    }
    settings.wasEnabled = [];
    await saveSettings(plugin, settings);
    showMessage(plugin.t("allReEnabled"), 2500);
}

export async function disableGroupPlugins(plugin: QuickPluginSwitcher, names: string[]): Promise<void> {
    const {settings} = plugin;
    for (const name of names) {
        if (name === plugin.name || !settings.installed[name]?.enabled) continue;
        settings.installed[name].groupInfo.groupWasEnabled = true;
        await setPetalEnabled(name, false);
        settings.installed[name].enabled = false;
    }
    await saveSettings(plugin, settings);
}

export async function reEnableGroupPlugins(plugin: QuickPluginSwitcher, names: string[]): Promise<void> {
    const {settings} = plugin;
    for (const name of names) {
        if (!settings.installed[name]) continue;
        const error = await setPetalEnabled(name, true);
        if (!error) {
            settings.installed[name].enabled = true;
            settings.installed[name].switched++;
        }
        settings.installed[name].groupInfo.groupWasEnabled = false;
    }
    await saveSettings(plugin, settings);
    showMessage(plugin.t("allReEnabled"), 2500);
}

export async function enableGroupPlugins(plugin: QuickPluginSwitcher, names: string[]): Promise<void> {
    for (const name of names) {
        await togglePlugin(plugin, name, true);
    }
    showMessage(plugin.t("groupEnabled"), 2500);
}

export async function disableGroupPluginsPlain(plugin: QuickPluginSwitcher, names: string[]): Promise<void> {
    const {settings} = plugin;
    for (const name of names) {
        if (name === plugin.name) continue;
        await setPetalEnabled(name, false);
        if (settings.installed[name]) settings.installed[name].enabled = false;
    }
    await saveSettings(plugin, settings);
    showMessage(plugin.t("groupDisabled"), 2500);
}

/**
 * Sets the startup delay of a plugin (seconds). 0 disables the delay.
 * The actual disable/re-enable happens at the next startup (see
 * applyDelayedStart) or immediately when triggered from the dialog.
 */
export async function setPluginDelay(plugin: QuickPluginSwitcher, name: string, seconds: number): Promise<void> {
    const entry = installedEntry(plugin.settings, name);
    entry.time = seconds;
    entry.delayed = seconds > 0;
    await saveSettings(plugin, plugin.settings);
}

/** Cancels a pending delayed enable for this session (plugin instance holds the timers). */
export function cancelDelayedEnable(plugin: QuickPluginSwitcher, name: string): void {
    plugin.cancelDelayedTimer(name);
}

/**
 * At startup: for every plugin with a delay configured and enabled, unload it
 * now and re-enable it after the configured number of seconds.
 */
export async function applyDelayedStart(plugin: QuickPluginSwitcher): Promise<void> {
    const {settings} = plugin;
    const petals = await loadPetals();
    const petalByName = new Map(petals.map((petal) => [petal.name, petal]));
    for (const name of Object.keys(settings.installed)) {
        const entry = settings.installed[name];
        if (!entry.delayed || entry.time <= 0 || !entry.enabled || name === plugin.name) continue;
        const petal = petalByName.get(name);
        if (petal?.enabled) {
            // Loaded at boot; unload now, then re-enable after the delay.
            await setPetalEnabled(name, false);
        }
        plugin.scheduleDelayedEnable(name, entry.time * 1000);
    }
}

/**
 * Refreshes the unified installed-plugin list: petals (enable state truth)
 * merged with bazaar metadata. Prunes uninstalled plugins and syncs the
 * persisted intent with the live state (like the original syncEnabled).
 */
export async function refreshInstalledRows(plugin: QuickPluginSwitcher): Promise<IPluginRow[]> {
    const {settings} = plugin;
    const [petals, installedPackages] = await Promise.all([loadPetals(), getInstalledPackages()]);
    const petalByName = new Map(petals.map((petal) => [petal.name, petal]));
    const packageByName = new Map(installedPackages.map((pkg) => [pkg.name, pkg]));

    // Sync our persisted intent with the live petal state for plugins without
    // special handling (delayed ones are reconciled by applyDelayedStart).
    for (const petal of petals) {
        const entry = installedEntry(settings, petal.name);
        if (!entry.delayed && petal.enabled !== entry.enabled) {
            entry.enabled = petal.enabled;
        } else if (entry.delayed && petal.enabled) {
            entry.enabled = true;
        }
    }
    pruneUninstalled(settings, new Set(petals.map((petal) => petal.name)));

    const rows: IPluginRow[] = petals.map((petal) => {
        const pkg = packageByName.get(petal.name);
        const entry = installedEntry(settings, petal.name);
        return {
            name: petal.name,
            displayName: petal.displayName || pkg?.preferredName || petal.name,
            version: petal.version || pkg?.version || "",
            author: pkg?.author || "",
            description: pkg?.preferredDesc || "",
            repoURL: pkg?.repoURL || "",
            enabled: petal.enabled,
            incompatible: petal.incompatible,
            entry,
            downloads: pkg?.downloads,
            updated: pkg?.updated
        };
    });
    await saveSettings(plugin, settings);
    for (const row of rows) {
        if (row.entry.commandified) {
            plugin.registerToggleCommandOnce(row.name, row.displayName);
        }
    }
    return rows;
}

export interface IUpdateScanResult {
    count: number;
    updates: Map<string, IBazaarPackage>;
}

/**
 * Scans for plugin updates. Skips ignored plugins and dev plugins (no repoURL).
 * Uses /api/bazaar/getUpdatedPackage when available and falls back to a manual
 * version comparison against the bazaar catalog.
 */
export async function scanUpdates(plugin: QuickPluginSwitcher, rows: IPluginRow[]): Promise<IUpdateScanResult> {
    const {settings} = plugin;
    const result: IUpdateScanResult = {count: 0, updates: new Map()};
    for (const row of rows) {
        row.entry.toUpdate = false;
        if (isUpdateIgnored(settings, row.name)) continue;
        if (!row.repoURL) continue; // dev plugin without bazaar metadata
    }

    let updatedDetails = await getUpdatedPackages();
    if (!updatedDetails) {
        // Older kernels: compare installed versions against the bazaar catalog.
        const catalog = await getBazaarPackages();
        updatedDetails = catalog
            .filter((pkg) => {
                const row = rows.find((candidate) => candidate.name === pkg.name);
                return row && row.repoURL && compareVersions(pkg.version, row.version) > 0;
            })
            .map((pkg) => ({installed: pkg}));
    }

    for (const detail of updatedDetails) {
        const pkg = detail.installed || detail.available;
        if (!pkg) continue;
        const row = rows.find((candidate) => candidate.name === pkg.name);
        if (!row || !row.repoURL) continue;
        if (isUpdateIgnored(settings, row.name)) continue;
        if (compareVersions(pkg.version, row.version) > 0) {
            row.entry.toUpdate = true;
            result.updates.set(row.name, pkg);
            result.count++;
        }
    }
    await saveSettings(plugin, settings);
    return result;
}

/** Updates a single plugin through the bazaar API. */
export async function updateOnePlugin(plugin: QuickPluginSwitcher, name: string): Promise<boolean> {
    const {settings} = plugin;
    if (isUpdateIgnored(settings, name)) {
        showMessage(plugin.t("updateIgnored"), 2500);
        return false;
    }
    const error = await updatePackage(name);
    if (error) {
        showMessage(error, 3500, "error");
        return false;
    }
    const entry = settings.installed[name];
    if (entry) entry.toUpdate = false;
    await saveSettings(plugin, settings);
    showMessage(plugin.t("updatedDone", {name}), 2500);
    return true;
}

/** Disables (if needed) then uninstalls a plugin. */
export async function uninstallOnePlugin(plugin: QuickPluginSwitcher, name: string): Promise<boolean> {
    if (name === plugin.name) {
        showMessage(plugin.t("selfCannotDisable"), 3000, "error");
        return false;
    }
    const petals = await loadPetals();
    const petal = petals.find((candidate) => candidate.name === name);
    if (petal?.enabled) {
        await setPetalEnabled(name, false);
    }
    const error = await uninstallPackage(name);
    if (error) {
        showMessage(error, 3500, "error");
        return false;
    }
    delete plugin.settings.installed[name];
    await saveSettings(plugin, plugin.settings);
    return true;
}

/** Registers a per-plugin toggle command ("commandified" in the original). */
export function registerToggleCommand(plugin: QuickPluginSwitcher, name: string, displayName: string): void {
    const entry = installedEntry(plugin.settings, name);
    entry.displayName = displayName;
    plugin.addCommand({
        langKey: `toggle-${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        langText: `${plugin.t("toggleCommand")} ${displayName}`,
        callback: async () => {
            const petals = await loadPetals();
            const petal = petals.find((candidate) => candidate.name === name);
            const enabled = petal?.enabled ?? false;
            const ok = await togglePlugin(plugin, name, !enabled);
            if (ok) {
                showMessage(`${displayName}: ${!enabled ? plugin.t("enabled") : plugin.t("disabled")}`, 2500);
            }
        }
    });
}
