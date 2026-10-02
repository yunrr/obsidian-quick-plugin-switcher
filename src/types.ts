// Shared types for the Quick Plugin Switcher SiYuan port.

/** Subset of /api/petal/loadPetals response items. */
export interface IPetal {
    name: string;
    displayName: string;
    version: string;
    enabled: boolean;
    incompatible: boolean;
    disabledInPublish: boolean;
    disallowInstall: boolean;
}

/** Subset of /api/bazaar/getBazaarPlugin|getInstalledPlugin package items. */
export interface IBazaarPackage {
    name: string;
    preferredName: string;
    preferredDesc: string;
    displayName?: Record<string, string> | null;
    description?: Record<string, string> | null;
    author: string;
    repoURL: string;
    repoHash: string;
    version: string;
    downloads?: number;
    updated?: string;
    stars?: number;
    openIssues?: number;
    installed?: boolean;
    enabled?: boolean;
    outdated?: boolean;
    current?: boolean;
    iconURL?: string;
    previewURL?: string;
    minAppVersion?: string;
    frontends?: string[] | null;
    incompatible?: boolean;
    invalidReason?: string;
}

export interface IBazaarPackageDetail {
    available?: IBazaarPackage | null;
    installed?: IBazaarPackage | null;
}

export interface IQPSGroupInfo {
    hidden: boolean;
    groupIndices: number[];
    groupWasEnabled: boolean;
}

/** Per-installed-plugin state persisted by this plugin. */
export interface IQPSInstalledEntry {
    /** Intent: the plugin should be enabled. The authoritative live state is petals.json. */
    enabled: boolean;
    switched: number;
    groupInfo: IQPSGroupInfo;
    delayed: boolean;
    /** Delay in seconds before the plugin is (re)enabled at startup. */
    time: number;
    commandified?: boolean;
    toUpdate?: boolean;
    /** Cached display name, needed to register toggle commands at startup. */
    displayName?: string;
}

export interface IQPSCommGroupInfo {
    hidden: boolean;
    groupIndices: number[];
}

/** Per-bazaar-plugin state persisted by this plugin. */
export interface IQPSCommEntry {
    groupCommInfo: IQPSCommGroupInfo;
    hasNote: boolean;
    note?: string;
}

export interface IQPSGroup {
    name: string;
    delayed: boolean;
    time: number;
    applied: boolean;
    hidden: boolean;
}

export interface IQPSCommGroup {
    name: string;
    hidden: boolean;
}

export interface IIgnoredUpdate {
    id: string;
    name: string;
}

export interface IQPSSettings {
    numberOfGroups: number;
    numberOfGroupsComm: number;
    showHotKeys: boolean;
    keepFilters: boolean;
    filters: string;
    selectedGroup: string;
    filtersComm: string;
    selectedGroupComm: string;
    sortByComm: string;
    invertComm: boolean;
    byAuthor: boolean;
    ignoredUpdates: IIgnoredUpdate[];
    wasEnabled: string[];
    installed: Record<string, IQPSInstalledEntry>;
    groups: Record<number, IQPSGroup>;
    groupsComm: Record<number, IQPSCommGroup>;
    commPlugins: Record<string, IQPSCommEntry>;
}

/** Unified row model used by the switcher dialog. */
export interface IPluginRow {
    name: string;
    displayName: string;
    version: string;
    author: string;
    description: string;
    repoURL: string;
    enabled: boolean;
    incompatible: boolean;
    entry: IQPSInstalledEntry;
    downloads?: number;
    updated?: string;
}
