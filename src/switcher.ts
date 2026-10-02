// Main switcher dialog (port of the original QPSModal): lists installed
// plugins with live enable toggles, filters, groups, delays, bulk power
// actions, update check and per-plugin context menus.
import {Dialog, Menu, showMessage} from "siyuan";
import {
    disableAllPlugins,
    disableGroupPlugins,
    disableGroupPluginsPlain,
    enableGroupPlugins,
    reEnableGroupPlugins,
    reEnablePlugins,
    refreshInstalledRows,
    scanUpdates,
    setPluginDelay,
    togglePlugin,
    uninstallOnePlugin,
    updateOnePlugin
} from "./actions.ts";
import {getWorkspaceInfo} from "./api.ts";
import {
    confirmAsync,
    promptAsync,
    showInfoDialog
} from "./dialogs.ts";
import {
    circlesHtml,
    groupColor,
    groupEmoji,
    groupName,
    groupIndexOf,
    pluginsInGroup,
    removeGroupEverywhere
} from "./groups.ts";
import {commEntry, ensureGroup, installedEntry, isUpdateIgnored, saveSettings} from "./storage.ts";
import {badge, iconButton, searchField, selectField, switchField} from "./ui.ts";
import {el, fuzzyMatch, menuItem, separatorItem} from "./utils.ts";
import type {IMenu} from "siyuan";
import type {IPluginRow} from "./types.ts";
import {BazaarDialog} from "./bazaar.ts";
import type QuickPluginSwitcher from "./index.ts";

const MAX_GROUPS_PER_PLUGIN = 6;

/** Menu.addItem accepts a single IMenu; this wrapper lets menu code stay list-like. */
function appendMenu(menu: Menu, ...items: IMenu[]): void {
    for (const item of items) {
        menu.addItem(item);
    }
}

interface IFilterOption {
    value: string;
    labelKey: string;
}

const FILTERS: IFilterOption[] = [
    {value: "all", labelKey: "filterAll"},
    {value: "enabled", labelKey: "filterEnabled"},
    {value: "disabled", labelKey: "filterDisabled"},
    {value: "enabledFirst", labelKey: "filterEnabledFirst"},
    {value: "mostSwitched", labelKey: "filterMostSwitched"},
    {value: "byGroup", labelKey: "filterByGroup"},
    {value: "hidden", labelKey: "filterHidden"}
];

export class SwitcherDialog {
    private dialog: Dialog;
    private headerEl!: HTMLElement;
    private searchRowEl!: HTMLElement;
    private groupsEl!: HTMLElement;
    private hotkeysEl!: HTMLElement;
    private itemsEl!: HTMLElement;
    private searchInput: HTMLInputElement | null = null;
    private rows: IPluginRow[] = [];
    private loading = true;
    private mousePos = {x: 0, y: 0};
    private hasUpdateScan = false;

    constructor(private plugin: QuickPluginSwitcher) {
        const {settings} = plugin;
        if (!settings.keepFilters) {
            settings.filters = "all";
            settings.byAuthor = false;
        }
        this.dialog = new Dialog({
            title: plugin.t("title"),
            content: `<div class="qps-dialog"></div>`,
            width: "720px",
            height: "640px",
            destroyCallback: () => this.onDestroy()
        });
        const content = this.dialog.element.querySelector(".qps-dialog") as HTMLElement;
        this.headerEl = el("div", {cls: "qps-header"});
        this.searchRowEl = el("div", {cls: "qps-search-row"});
        this.groupsEl = el("div", {cls: "qps-groups"});
        this.hotkeysEl = el("div", {cls: "qps-hk"});
        this.itemsEl = el("div", {cls: "qps-items"});
        content.append(this.headerEl, this.searchRowEl, this.groupsEl, this.hotkeysEl, this.itemsEl);

        const dialogEl = this.dialog.element;
        dialogEl.addEventListener("mousemove", this.onMouseMove);
        dialogEl.addEventListener("keydown", this.onKeyDown);
        dialogEl.addEventListener("contextmenu", this.onContextMenu);
        dialogEl.addEventListener("dblclick", this.onDblClick);

        void this.reload();
    }

    private t = (key: string, params?: Record<string, string | number>) => this.plugin.t(key, params);

    private onDestroy(): void {
        const dialogEl = this.dialog.element;
        dialogEl.removeEventListener("mousemove", this.onMouseMove);
        dialogEl.removeEventListener("keydown", this.onKeyDown);
        dialogEl.removeEventListener("contextmenu", this.onContextMenu);
        dialogEl.removeEventListener("dblclick", this.onDblClick);
    }

    private onMouseMove = (event: MouseEvent): void => {
        this.mousePos = {x: event.clientX, y: event.clientY};
    };

    private onKeyDown = async (event: KeyboardEvent): Promise<void> => {
        const active = document.activeElement;
        if (active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName)) return;
        const target = document.elementFromPoint(this.mousePos.x, this.mousePos.y);
        if (!target) return;

        const groupEl = (target as HTMLElement).closest(".qps-group");
        if (groupEl && event.key === "h") {
            const index = parseInt(groupEl.getAttribute("data-index") || "0", 10);
            await this.toggleGroupVisibility(index);
            return;
        }

        const itemEl = (target as HTMLElement).closest(".qps-item") as HTMLElement | null;
        if (!itemEl) return;
        const row = this.rows.find((candidate) => candidate.name === itemEl.getAttribute("data-name"));
        if (!row) return;

        const key = parseInt(event.key, 10);
        if (key >= 1 && key <= this.plugin.settings.numberOfGroups && row.name !== this.plugin.name) {
            const indices = row.entry.groupInfo.groupIndices;
            if (indices.length >= MAX_GROUPS_PER_PLUGIN || indices.includes(key)) return;
            indices.push(key);
            if (this.plugin.settings.groups[key]?.hidden) row.entry.groupInfo.hidden = true;
            await saveSettings(this.plugin, this.plugin.settings);
            this.renderItems();
        } else if (event.key === "0" || event.key === "Delete" || event.key === "Backspace") {
            await this.removeRowGroups(row, itemEl);
        } else if (event.key === "g") {
            this.openRepo(row);
        } else if (event.key === "s") {
            await this.openPluginSettings(row);
        } else if (event.key === "i") {
            this.showInfo(row);
        } else if (event.key === "f" && this.plugin.isDesktopLike) {
            await this.openPluginFolder(row.name);
        }
    };

    private onContextMenu = async (event: MouseEvent): Promise<void> => {
        const target = event.target as HTMLElement;
        const groupEl = target.closest(".qps-group") as HTMLElement | null;
        if (groupEl) {
            event.preventDefault();
            this.showGroupMenu(event, parseInt(groupEl.getAttribute("data-index") || "0", 10));
            return;
        }
        const itemEl = target.closest(".qps-item") as HTMLElement | null;
        if (!itemEl) return;
        const row = this.rows.find((candidate) => candidate.name === itemEl.getAttribute("data-name"));
        if (!row) return;
        event.preventDefault();
        this.showItemMenu(event, row);
    };

    private onDblClick = async (event: MouseEvent): Promise<void> => {
        const target = event.target as HTMLElement;
        const groupEl = target.closest(".qps-group") as HTMLElement | null;
        if (groupEl) {
            const index = parseInt(groupEl.getAttribute("data-index") || "0", 10);
            const circle = target.closest(".qps-group-circle");
            if (circle) {
                await this.editGroupDelay(index);
            } else {
                await this.renameGroup(index);
            }
            return;
        }
        const nameEl = target.closest(".qps-item-name-wrap") as HTMLElement | null;
        if (!nameEl) return;
        const itemEl = nameEl.closest(".qps-item") as HTMLElement | null;
        const row = this.rows.find((candidate) => candidate.name === itemEl?.getAttribute("data-name"));
        if (!row || row.name === this.plugin.name) return;
        await this.editPluginDelay(row);
    };

    // ---------- data ----------

    private async reload(): Promise<void> {
        this.loading = true;
        this.renderItems();
        try {
            this.rows = await refreshInstalledRows(this.plugin);
        } finally {
            this.loading = false;
            this.renderHeader();
            this.renderGroups();
            this.renderItems();
        }
    }

    private getCounts() {
        const hidden = this.rows.filter((row) => row.entry.groupInfo.hidden).length;
        const enabled = this.rows.filter((row) => row.enabled).length;
        return {all: this.rows.length, enabled, disabled: this.rows.length - enabled, hidden};
    }

    // ---------- rendering ----------

    private renderHeader(): void {
        const {settings} = this.plugin;
        this.headerEl.replaceChildren();
        const counts = this.getCounts();
        const countFor = (value: string): number => {
            if (value === "all" || value === "enabledFirst" || value === "mostSwitched") return counts.all;
            if (value === "enabled") return counts.enabled;
            if (value === "disabled") return counts.disabled;
            if (value === "hidden") return counts.hidden;
            return counts.all;
        };
        this.headerEl.append(
            selectField(
                FILTERS.map((filter) => ({
                    value: filter.value,
                    label: `${this.t(filter.labelKey)}${filter.value === "byGroup" ? "" : `(${countFor(filter.value)})`}`
                })),
                settings.filters,
                (value) => {
                    settings.filters = value;
                    void saveSettings(this.plugin, settings);
                    this.renderHeader();
                    this.renderItems();
                }
            )
        );

        if (settings.filters === "mostSwitched" && this.rows.some((row) => row.entry.switched !== 0)) {
            this.headerEl.append(iconButton("iconQRefresh", this.t("resetSwitched"), async () => {
                const confirmed = await confirmAsync(this.t("title"), this.t("resetSwitchedConfirm"));
                if (!confirmed) return;
                for (const row of this.rows) row.entry.switched = 0;
                await saveSettings(this.plugin, this.plugin.settings);
                this.renderItems();
            }));
        }

        if (settings.filters === "byGroup") {
            const options = [{value: "SelectGroup", label: `${this.t("selectGroup")}(${counts.all})`}];
            for (let index = 1; index <= settings.numberOfGroups; index++) {
                if (!pluginsInGroup(settings, index, false).length) continue;
                ensureGroup(settings, index);
                options.push({
                    value: `Group${index}`,
                    label: `${groupEmoji(index)}${groupName(settings, index, false, this.t)}`
                });
            }
            this.headerEl.append(selectField(options, settings.selectedGroup, (value) => {
                settings.selectedGroup = value;
                void saveSettings(this.plugin, settings);
                this.renderItems();
            }));
        }

        const power = iconButton("iconQPower", this.t("powerMenu"), (event) => this.showPowerMenu(event));
        power.classList.add("qps-power-btn");
        this.headerEl.append(power);
        this.headerEl.append(iconButton("iconQStore", this.t("bazaar"), () => this.openBazaar()));
        const updateBtn = iconButton("iconQZap", this.t("checkUpdates"), async (event) => {
            await this.onCheckUpdates(event);
        });
        if (this.hasUpdateScan && this.rows.some((row) => row.entry.toUpdate)) {
            updateBtn.classList.add("qps-red");
        }
        this.headerEl.append(updateBtn);
    }

    private renderSearchRow(): void {
        const {settings} = this.plugin;
        this.searchRowEl.replaceChildren();
        this.searchInput = searchField({
            placeholder: this.t("searchPlaceholder"),
            value: settings.keepFilters ? this.searchValue : "",
            cls: "qps-search-input",
            onInput: (value) => {
                this.searchValue = value;
                this.renderItems();
            }
        });
        this.searchRowEl.append(this.searchInput);
        const authorLabel = el("label", {cls: "qps-check"});
        const authorCheck = switchField(settings.byAuthor, (checked) => {
            settings.byAuthor = checked;
            void saveSettings(this.plugin, settings);
            this.renderItems();
        }, this.t("byAuthor"));
        authorLabel.append(authorCheck, el("span", {text: this.t("byAuthor")}));
        this.searchRowEl.append(authorLabel);
    }

    private searchValue = "";

    private renderGroups(): void {
        const {settings} = this.plugin;
        this.groupsEl.replaceChildren();
        for (let index = 1; index <= settings.numberOfGroups; index++) {
            ensureGroup(settings, index);
            const group = settings.groups[index];
            const container = el("span", {
                cls: "qps-group",
                attrs: {"data-index": String(index)}
            });
            container.append(el("span", {
                cls: "qps-group-circle",
                html: "&nbsp;",
                attrs: {style: `background-color:${groupColor(index)}`, title: this.t("groupDelayHint")}
            }));
            container.append(el("span", {
                cls: "qps-group-name",
                text: groupName(settings, index, false, this.t),
                attrs: group.hidden ? {style: "text-decoration:line-through;opacity:.6"} : {}
            }));
            this.groupsEl.append(container);
        }
        if (this.plugin.isDesktopLike) {
            this.groupsEl.append(el("span", {cls: "qps-groups-hint", text: this.t("groupsHintDesktop")}));
        } else {
            this.groupsEl.append(el("span", {cls: "qps-groups-hint", text: this.t("groupsHintMobile")}));
        }
    }

    private renderItems(): void {
        if (this.loading) {
            this.itemsEl.replaceChildren(el("div", {cls: "qps-loading", text: this.t("loading")}));
            return;
        }
        const visible = this.visibleRows();
        this.itemsEl.replaceChildren();
        if (!visible.length) {
            this.itemsEl.append(el("div", {cls: "qps-loading", text: this.t("noResults")}));
            return;
        }
        const fragment = document.createDocumentFragment();
        for (const row of visible) {
            fragment.append(this.renderRow(row));
        }
        this.itemsEl.append(fragment);
        if (!this.searchRowEl.childElementCount) {
            this.renderSearchRow();
            this.renderHotkeys();
        }
    }

    private visibleRows(): IPluginRow[] {
        const {settings} = this.plugin;
        let list = this.rows.filter((row) => fuzzyMatch(this.matchText(row), this.searchValue) !== null);
        if (settings.filters !== "byGroup" && settings.filters !== "hidden") {
            list = list.filter((row) => !row.entry.groupInfo.hidden);
        }
        switch (settings.filters) {
            case "enabled":
                list = list.filter((row) => row.enabled);
                break;
            case "disabled":
                list = list.filter((row) => !row.enabled);
                break;
            case "byGroup": {
                const index = groupIndexOf(settings.selectedGroup);
                if (index > 0) {
                    list = list.filter((row) => row.entry.groupInfo.groupIndices.includes(index));
                }
                break;
            }
            case "hidden":
                list = list.filter((row) => row.entry.groupInfo.hidden);
                break;
            default:
                break;
        }
        const byName = (a: IPluginRow, b: IPluginRow) =>
            a.displayName.localeCompare(b.displayName);
        switch (settings.filters) {
            case "enabledFirst":
                list = [...list.filter((row) => row.enabled).sort(byName),
                    ...list.filter((row) => !row.enabled).sort(byName)];
                break;
            case "mostSwitched":
                list = [...list].sort((a, b) =>
                    b.entry.switched - a.entry.switched || byName(a, b));
                break;
            default:
                list = [...list].sort(byName);
        }
        return list;
    }

    private matchText(row: IPluginRow): string {
        return this.plugin.settings.byAuthor ? `${row.displayName} ${row.author}` : row.displayName;
    }

    private renderRow(row: IPluginRow): HTMLElement {
        const {settings} = this.plugin;
        const item = el("div", {cls: "qps-item", attrs: {"data-name": row.name}});
        if (!row.enabled) item.classList.add("qps-item--disabled");
        if (row.name === this.plugin.name) item.classList.add("qps-item--self");
        if (row.entry.toUpdate) item.classList.add("qps-item--update");
        if (row.entry.delayed && row.entry.time > 0) item.classList.add("qps-item--delayed");
        if (row.incompatible) item.classList.add("qps-item--incompatible");

        const toggle = switchField(row.enabled, async (checked) => {
            const ok = await togglePlugin(this.plugin, row.name, checked);
            if (ok) {
                row.enabled = checked;
                this.renderHeader();
                this.renderItems();
            }
        });
        toggle.disabled = row.name === this.plugin.name || row.incompatible;
        item.append(toggle);

        const nameWrap = el("span", {cls: "qps-item-name-wrap"});
        nameWrap.append(el("span", {cls: "qps-item-name", text: row.displayName}));
        if (row.version) {
            nameWrap.append(el("span", {cls: "qps-item-ver", text: `v${row.version}`}));
        }
        if (row.entry.delayed && row.entry.time > 0) {
            nameWrap.append(badge(`${row.entry.time}s`, "qps-badge--delay"));
        }
        if (row.entry.commandified) {
            nameWrap.append(badge(this.t("commandBadge"), "qps-badge--cmd"));
        }
        item.append(nameWrap);

        const circles = el("span", {cls: "qps-item-circles"});
        circles.innerHTML = circlesHtml(row.entry.groupInfo.groupIndices);
        item.append(circles);
        return item;
    }

    private renderHotkeys(): void {
        const {settings} = this.plugin;
        this.hotkeysEl.replaceChildren();
        if (!settings.showHotKeys || !this.plugin.isDesktopLike) return;
        this.hotkeysEl.append(el("span", {
            html: this.t("hotkeysHint", {n: settings.numberOfGroups})
        }));
    }

    // ---------- actions ----------

    private openBazaar(): void {
        this.dialog.destroy();
        new BazaarDialog(this.plugin);
    }

    private openRepo(row: IPluginRow): void {
        if (!row.repoURL) {
            showMessage(this.t("noRepo"), 2500);
            return;
        }
        window.open(row.repoURL, "_blank");
    }

    private async openPluginSettings(row: IPluginRow): Promise<void> {
        const instance = this.plugin.app.plugins.find((candidate) => candidate.name === row.name);
        if (instance?.setting) {
            instance.openSetting();
            return;
        }
        showMessage(this.t("noSettings"), 2500);
    }

    private showInfo(row: IPluginRow): void {
        showInfoDialog({
            title: row.displayName,
            rows: [
                {label: this.t("infoName"), value: row.name},
                {label: this.t("infoVersion"), value: row.version},
                {label: this.t("infoAuthor"), value: row.author},
                ...(row.repoURL ? [{label: "URL", value: row.repoURL, link: row.repoURL}] : []),
                {label: this.t("infoDesc"), value: row.description || "-"}
            ]
        });
    }

    private async openPluginFolder(name: string): Promise<void> {
        const workspace = await getWorkspaceInfo();
        if (!workspace) {
            showMessage(this.t("operationFailed"), 2500, "error");
            return;
        }
        const requireFn = (window as unknown as { require?: (module: string) => { shell?: { openPath: (path: string) => Promise<string> } } }).require;
        if (!requireFn) {
            showMessage(this.t("desktopOnly"), 2500);
            return;
        }
        try {
            const electron = requireFn("electron");
            await electron.shell?.openPath(`${workspace.workspaceDir}/data/plugins/${name}`);
        } catch (error) {
            console.warn("QPS: openPath failed", error);
            showMessage(this.t("operationFailed"), 2500, "error");
        }
    }

    private async editPluginDelay(row: IPluginRow): Promise<void> {
        const value = await promptAsync({
            title: this.t("delayTitle", {name: row.displayName}),
            label: this.t("delayLabel"),
            value: String(row.entry.time || 0),
            type: "number"
        });
        if (value === null) return;
        const seconds = parseInt(value, 10) || 0;
        await setPluginDelay(this.plugin, row.name, seconds);
        this.renderItems();
    }

    private async renameGroup(index: number): Promise<void> {
        const {settings} = this.plugin;
        ensureGroup(settings, index);
        const value = await promptAsync({
            title: this.t("renameGroupTitle"),
            value: settings.groups[index].name,
            placeholder: groupName(settings, index, false, this.t)
        });
        if (value === null) return;
        settings.groups[index].name = value.trim();
        await saveSettings(this.plugin, settings);
        this.renderGroups();
        this.renderHeader();
    }

    private async editGroupDelay(index: number): Promise<void> {
        const {settings} = this.plugin;
        ensureGroup(settings, index);
        const value = await promptAsync({
            title: this.t("groupDelayTitle", {name: groupName(settings, index, false, this.t)}),
            label: this.t("delayLabel"),
            value: String(settings.groups[index].time || 0),
            type: "number"
        });
        if (value === null) return;
        const seconds = parseInt(value, 10) || 0;
        settings.groups[index].time = seconds;
        settings.groups[index].delayed = seconds > 0;
        settings.groups[index].applied = seconds > 0;
        for (const name of pluginsInGroup(settings, index, false)) {
            await setPluginDelay(this.plugin, name, seconds);
        }
        await saveSettings(this.plugin, settings);
        await this.reload();
    }

    private async toggleGroupVisibility(index: number): Promise<void> {
        const {settings} = this.plugin;
        ensureGroup(settings, index);
        const inGroup = pluginsInGroup(settings, index, false);
        if (!settings.groups[index].hidden && !inGroup.length) {
            showMessage(this.t("emptyGroup"), 2500);
            return;
        }
        settings.groups[index].hidden = !settings.groups[index].hidden;
        for (const name of Object.keys(settings.installed)) {
            const entry = settings.installed[name];
            entry.groupInfo.hidden = entry.groupInfo.groupIndices.some((groupIndex) => settings.groups[groupIndex]?.hidden);
        }
        await saveSettings(this.plugin, settings);
        this.renderGroups();
        this.renderItems();
    }

    private async removeRowGroups(row: IPluginRow, itemEl: HTMLElement): Promise<void> {
        const indices = [...row.entry.groupInfo.groupIndices];
        if (!indices.length) return;
        if (indices.length === 1) {
            row.entry.groupInfo.groupIndices = [];
            if (this.plugin.settings.selectedGroup === `Group${indices[0]}` &&
                pluginsInGroup(this.plugin.settings, indices[0], false).length === 0) {
                this.plugin.settings.selectedGroup = "SelectGroup";
            }
            await saveSettings(this.plugin, this.plugin.settings);
            this.renderItems();
            return;
        }
        const menu = new Menu();
        appendMenu(menu, menuItem({label: this.t("removeGroups"), disabled: true}));
        appendMenu(menu, separatorItem());
        appendMenu(menu, menuItem({
            label: this.t("allGroups"),
            click: async () => {
                row.entry.groupInfo.groupIndices = [];
                await saveSettings(this.plugin, this.plugin.settings);
                this.renderItems();
            }
        }));
        for (const index of indices) {
            appendMenu(menu, menuItem({
                label: `${groupEmoji(index)} ${this.t("groupN", {n: index})}`,
                click: async () => {
                    row.entry.groupInfo.groupIndices = row.entry.groupInfo.groupIndices.filter((candidate) => candidate !== index);
                    await saveSettings(this.plugin, this.plugin.settings);
                    this.renderItems();
                }
            }));
        }
        const rect = itemEl.getBoundingClientRect();
        menu.open({x: rect.left, y: rect.bottom});
    }

    private showGroupMenu(event: MouseEvent, index: number): void {
        const {settings} = this.plugin;
        ensureGroup(settings, index);
        const inGroup = pluginsInGroup(settings, index, false);
        const menu = new Menu();
        appendMenu(menu, menuItem({
            label: this.t("groupDelay"),
            icon: "iconQClock",
            click: () => void this.editGroupDelay(index)
        }));
        appendMenu(menu, separatorItem());
        appendMenu(menu, menuItem({
            label: this.t("showHideGroup"),
            icon: settings.groups[index].hidden ? "iconQEye" : "iconQEyeOff",
            click: () => void this.toggleGroupVisibility(index)
        }));
        appendMenu(menu, separatorItem());
        appendMenu(menu, menuItem({
            label: this.t("enableAllInGroup"),
            icon: "iconQPower",
            disabled: !inGroup.some((name) => settings.installed[name] && !settings.installed[name].enabled && name !== this.plugin.name),
            click: () => void enableGroupPlugins(this.plugin, inGroup).then(() => this.reload())
        }));
        appendMenu(menu, menuItem({
            label: this.t("disableAllInGroup"),
            icon: "iconQPower",
            disabled: !inGroup.some((name) => settings.installed[name]?.enabled && name !== this.plugin.name),
            click: () => void disableGroupPluginsPlain(this.plugin, inGroup).then(() => this.reload())
        }));
        appendMenu(menu, separatorItem());
        appendMenu(menu, menuItem({
            label: this.t("renameGroup"),
            click: () => void this.renameGroup(index)
        }));
        appendMenu(menu, menuItem({
            label: this.t("clearGroup"),
            icon: "iconQUserMinus",
            disabled: !inGroup.length,
            click: async () => {
                removeGroupEverywhere(settings, index, false);
                await saveSettings(this.plugin, settings);
                this.renderGroups();
                this.renderHeader();
                this.renderItems();
            }
        }));
        menu.open({x: event.clientX, y: event.clientY});
    }

    private showPowerMenu(event: MouseEvent): void {
        const {settings} = this.plugin;
        const menu = new Menu();
        if (settings.wasEnabled.length > 0) {
            appendMenu(menu, menuItem({
                label: this.t("reEnableAll"),
                icon: "iconQPower",
                click: async () => {
                    await reEnablePlugins(this.plugin);
                    this.renderHeader();
                    await this.reload();
                }
            }));
            appendMenu(menu, menuItem({
                label: this.t("skipReEnable"),
                icon: "iconQRefresh",
                click: async () => {
                    const confirmed = await confirmAsync(this.t("title"), this.t("skipReEnableConfirm"));
                    if (!confirmed) {
                        showMessage(this.t("cancelled"), 2000);
                        return;
                    }
                    settings.wasEnabled = [];
                    await saveSettings(this.plugin, settings);
                    showMessage(this.t("done"), 2000);
                }
            }));
        } else {
            appendMenu(menu, menuItem({
                label: this.t("disableAll"),
                icon: "iconQPower",
                click: async () => {
                    await disableAllPlugins(this.plugin);
                    this.renderHeader();
                    await this.reload();
                }
            }));
        }
        appendMenu(menu, separatorItem());
        appendMenu(menu, menuItem({label: this.t("toggleByGroup"), disabled: true}));
        for (let index = 1; index <= settings.numberOfGroups; index++) {
            ensureGroup(settings, index);
            const inGroup = pluginsInGroup(settings, index, false);
            const previous = inGroup.filter((name) => settings.installed[name]?.groupInfo.groupWasEnabled);
            if (!inGroup.length || (!inGroup.some((name) => settings.installed[name]?.enabled && name !== this.plugin.name) && !previous.length)) {
                continue;
            }
            const title = groupName(settings, index, false, this.t);
            if (previous.length) {
                appendMenu(menu, menuItem({
                    label: `${groupEmoji(index)} ${this.t("reEnableGroup")} ${title}`,
                    icon: "iconQPower",
                    click: async () => {
                        await reEnableGroupPlugins(this.plugin, previous);
                        this.renderHeader();
                        await this.reload();
                    }
                }));
                appendMenu(menu, menuItem({
                    label: this.t("skipReEnable"),
                    icon: "iconQRefresh",
                    click: async () => {
                        const confirmed = await confirmAsync(this.t("title"), this.t("skipReEnableConfirm"));
                        if (!confirmed) {
                            showMessage(this.t("cancelled"), 2000);
                            return;
                        }
                        for (const name of previous) {
                            settings.installed[name].groupInfo.groupWasEnabled = false;
                        }
                        await saveSettings(this.plugin, settings);
                        showMessage(this.t("done"), 2000);
                    }
                }));
            } else {
                appendMenu(menu, menuItem({
                    label: `${groupEmoji(index)} ${title}`,
                    icon: "iconQPower",
                    click: async () => {
                        await disableGroupPlugins(this.plugin, inGroup);
                        showMessage(this.t("groupDisabled"), 2500);
                        this.renderHeader();
                        await this.reload();
                    }
                }));
            }
        }
        menu.open({x: event.clientX, y: event.clientY});
    }

    private async onCheckUpdates(event: MouseEvent): Promise<void> {
        const pending = this.rows.filter((row) => row.entry.toUpdate && !isUpdateIgnored(this.plugin.settings, row.name));
        if (pending.length) {
            const menu = new Menu();
            appendMenu(menu, menuItem({
                label: this.t("updateAll", {n: pending.length}),
                icon: "iconQDownload",
                click: async () => {
                    for (const row of pending) {
                        await updateOnePlugin(this.plugin, row.name);
                    }
                    this.hasUpdateScan = false;
                    await this.reload();
                }
            }));
            appendMenu(menu, menuItem({
                label: this.t("searchAgain"),
                icon: "iconQRefresh",
                click: () => void this.runUpdateScan()
            }));
            menu.open({x: event.clientX, y: event.clientY});
            return;
        }
        await this.runUpdateScan();
    }

    private async runUpdateScan(): Promise<void> {
        showMessage(this.t("scanningUpdates"), 1500);
        const result = await scanUpdates(this.plugin, this.rows);
        this.hasUpdateScan = true;
        if (result.count > 0) {
            showMessage(this.t("updatesFound", {n: result.count}), 3000);
        } else {
            showMessage(this.t("noUpdates"), 3000);
        }
        this.renderHeader();
        this.renderItems();
    }

    private showItemMenu(event: MouseEvent, row: IPluginRow): void {
        const {settings} = this.plugin;
        const isSelf = row.name === this.plugin.name;
        const menu = new Menu();

        if (this.plugin.isDesktopLike) {
            appendMenu(menu, menuItem({
                label: this.t("pluginFolder"),
                icon: "iconQFolder",
                click: () => void this.openPluginFolder(row.name)
            }));
        }
        appendMenu(menu, menuItem({
            label: this.t("pluginInfo"),
            icon: "iconQInfo",
            click: () => this.showInfo(row)
        }));
        if (row.repoURL) {
            appendMenu(menu, menuItem({
                label: this.t("pluginRepo"),
                icon: "iconQGithub",
                click: () => this.openRepo(row)
            }));
        }
        appendMenu(menu, menuItem({
            label: this.t("pluginSettings"),
            icon: "iconQSettings",
            click: () => void this.openPluginSettings(row)
        }));
        appendMenu(menu, separatorItem());
        appendMenu(menu, menuItem({
            label: this.t("pluginDelay"),
            icon: "iconQClock",
            disabled: isSelf,
            click: () => void this.editPluginDelay(row)
        }));
        const ignored = isUpdateIgnored(settings, row.name);
        if (row.repoURL) {
            appendMenu(menu, menuItem({
                label: ignored ? this.t("updatesIgnored") : this.t("ignoreUpdates"),
                icon: "iconQSlash",
                disabled: ignored,
                click: async () => {
                    settings.ignoredUpdates.push({id: row.name, name: row.displayName});
                    row.entry.toUpdate = false;
                    await saveSettings(this.plugin, settings);
                    this.renderHeader();
                    this.renderItems();
                }
            }));
            appendMenu(menu, menuItem({
                label: this.t("updatePlugin"),
                icon: "iconQDownload",
                disabled: ignored || !row.repoURL,
                click: async () => {
                    if (await updateOnePlugin(this.plugin, row.name)) {
                        await this.reload();
                    }
                }
            }));
        }
        appendMenu(menu, menuItem({
            label: this.t("uninstall"),
            icon: "iconQTrash",
            disabled: isSelf,
            click: async () => {
                const confirmed = await confirmAsync(this.t("title"), this.t("uninstallConfirm", {name: row.displayName}));
                if (!confirmed) return;
                if (await uninstallOnePlugin(this.plugin, row.name)) {
                    showMessage(this.t("uninstalled", {name: row.displayName}), 2500);
                    await this.reload();
                }
            }
        }));
        if (!isSelf) {
            appendMenu(menu, menuItem({
                label: row.entry.commandified ? this.t("removeToggleCommand") : this.t("addToggleCommand"),
                icon: "iconQRepeat",
                click: async () => {
                    row.entry.commandified = !row.entry.commandified;
                    if (row.entry.commandified) {
                        row.entry.displayName = row.displayName;
                        this.plugin.registerToggleCommandOnce(row.name, row.displayName);
                    }
                    await saveSettings(this.plugin, settings);
                    this.renderItems();
                }
            }));
            appendMenu(menu, separatorItem());
            appendMenu(menu, menuItem({
                label: this.t("addToGroup"),
                icon: "iconQUserPlus",
                submenu: this.groupSubMenu(row, true)
            }));
            appendMenu(menu, menuItem({
                label: this.t("removeFromGroup"),
                icon: "iconQUserMinus",
                submenu: this.groupSubMenu(row, false)
            }));
        }
        menu.open({x: event.clientX, y: event.clientY});
    }

    private groupSubMenu(row: IPluginRow, add: boolean): Array<ReturnType<typeof menuItem>> {
        const {settings} = this.plugin;
        const items: Array<ReturnType<typeof menuItem>> = [];
        for (let index = 1; index <= settings.numberOfGroups; index++) {
            ensureGroup(settings, index);
            const member = row.entry.groupInfo.groupIndices.includes(index);
            if (add) {
                items.push(menuItem({
                    label: `${groupEmoji(index)} ${groupName(settings, index, false, this.t)}`,
                    disabled: member || row.entry.groupInfo.groupIndices.length >= MAX_GROUPS_PER_PLUGIN,
                    click: async () => {
                        row.entry.groupInfo.groupIndices.push(index);
                        if (settings.groups[index]?.hidden) row.entry.groupInfo.hidden = true;
                        await saveSettings(this.plugin, settings);
                        this.renderItems();
                    }
                }));
            } else {
                items.push(menuItem({
                    label: `${groupEmoji(index)} ${groupName(settings, index, false, this.t)}`,
                    disabled: !member,
                    click: async () => {
                        row.entry.groupInfo.groupIndices = row.entry.groupInfo.groupIndices.filter((candidate) => candidate !== index);
                        await saveSettings(this.plugin, settings);
                        this.renderItems();
                    }
                }));
            }
        }
        if (!add) {
            items.push(separatorItem());
            items.push(menuItem({
                label: this.t("allGroups"),
                disabled: !row.entry.groupInfo.groupIndices.length,
                click: async () => {
                    row.entry.groupInfo.groupIndices = [];
                    await saveSettings(this.plugin, settings);
                    this.renderItems();
                }
            }));
        }
        return items;
    }

    /** Marks group membership for a bazaar plugin (shared helper). */
    static setCommGroups(plugin: QuickPluginSwitcher, name: string, indices: number[]): void {
        commEntry(plugin.settings, name).groupCommInfo.groupIndices = indices;
        void saveSettings(plugin, plugin.settings);
    }
}
