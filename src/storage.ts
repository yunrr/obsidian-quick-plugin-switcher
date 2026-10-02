// Settings persistence (per-plugin storage via Plugin.loadData/saveData).
import type {Plugin} from "siyuan";
import type {IQPSCommEntry, IQPSCommGroup, IQPSGroup, IQPSInstalledEntry, IQPSSettings} from "./types.ts";

export const STORAGE_NAME = "qps-settings";

export const newGroupInfo = () => ({
    hidden: false,
    groupIndices: [],
    groupWasEnabled: false
});

export const newInstalledEntry = (): IQPSInstalledEntry => ({
    enabled: false,
    switched: 0,
    groupInfo: newGroupInfo(),
    delayed: false,
    time: 0
});

export const newCommEntry = (): IQPSCommEntry => ({
    groupCommInfo: {hidden: false, groupIndices: []},
    hasNote: false,
    note: ""
});

export const DEFAULT_SETTINGS: IQPSSettings = {
    numberOfGroups: 4,
    numberOfGroupsComm: 4,
    showHotKeys: true,
    keepFilters: true,
    filters: "all",
    selectedGroup: "SelectGroup",
    filtersComm: "all",
    selectedGroupComm: "SelectGroup",
    sortByComm: "downloads",
    invertComm: false,
    byAuthor: false,
    ignoredUpdates: [],
    wasEnabled: [],
    installed: {},
    groups: {},
    groupsComm: {},
    commPlugins: {}
};

export async function loadSettings(plugin: Plugin): Promise<IQPSSettings> {
    const stored = (await plugin.loadData(STORAGE_NAME)) as Partial<IQPSSettings> | null;
    const settings: IQPSSettings = {...DEFAULT_SETTINGS, ...(stored || {})};
    settings.installed = {...(stored?.installed || {})};
    settings.commPlugins = {...(stored?.commPlugins || {})};
    settings.groups = {...(stored?.groups || {})};
    settings.groupsComm = {...(stored?.groupsComm || {})};
    settings.ignoredUpdates = [...(stored?.ignoredUpdates || [])];
    settings.wasEnabled = [...(stored?.wasEnabled || [])];
    return settings;
}

export async function saveSettings(plugin: Plugin, settings: IQPSSettings): Promise<void> {
    await plugin.saveData(STORAGE_NAME, settings);
}

/** Returns the persisted entry for an installed plugin, creating it if needed. */
export function installedEntry(settings: IQPSSettings, name: string): IQPSInstalledEntry {
    if (!settings.installed[name]) {
        settings.installed[name] = newInstalledEntry();
    }
    if (!settings.installed[name].groupInfo) {
        settings.installed[name].groupInfo = newGroupInfo();
    }
    return settings.installed[name];
}

export function commEntry(settings: IQPSSettings, name: string): IQPSCommEntry {
    if (!settings.commPlugins[name]) {
        settings.commPlugins[name] = newCommEntry();
    }
    if (!settings.commPlugins[name].groupCommInfo) {
        settings.commPlugins[name].groupCommInfo = {hidden: false, groupIndices: []};
    }
    return settings.commPlugins[name];
}

/** Removes state of plugins that are no longer installed on disk. */
export function pruneUninstalled(settings: IQPSSettings, installedNames: Set<string>): void {
    for (const name of Object.keys(settings.installed)) {
        if (!installedNames.has(name)) {
            delete settings.installed[name];
        }
    }
}

export function ensureGroup(settings: IQPSSettings, index: number): IQPSGroup {
    if (!settings.groups[index]) {
        settings.groups[index] = {name: "", delayed: false, time: 0, applied: false, hidden: false};
    }
    return settings.groups[index];
}

export function ensureCommGroup(settings: IQPSSettings, index: number): IQPSCommGroup {
    if (!settings.groupsComm[index]) {
        settings.groupsComm[index] = {name: "", hidden: false};
    }
    return settings.groupsComm[index];
}

export function isUpdateIgnored(settings: IQPSSettings, name: string): boolean {
    return settings.ignoredUpdates.some((ignored) => ignored.id === name);
}
