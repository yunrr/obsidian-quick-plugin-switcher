// Bazaar (community catalog) dialog, port of the original CPModal: browse,
// search, sort, filter, install/uninstall, README viewer, notes and groups.
import {Dialog, Menu, showMessage} from "siyuan";
import {
    getBazaarPackages,
    getInstalledPackages,
    getPackageREADME,
    installPackage,
    setPetalEnabled,
    uninstallPackage
} from "./api.ts";
import {showJsonListDialog, showNoteDialog, showReadmeDialog} from "./dialogs.ts";
import {circlesHtml, groupColor, groupEmoji, groupName, groupIndexOf, pluginsInGroup, removeGroupEverywhere} from "./groups.ts";
import {commEntry, ensureCommGroup, isUpdateIgnored, saveSettings} from "./storage.ts";
import {iconButton, searchField, selectField, switchField} from "./ui.ts";
import {el, escapeHtml, formatNumber, highlightText, menuItem, separatorItem, timeAgo} from "./utils.ts";
import type {IBazaarPackage} from "./types.ts";
import type QuickPluginSwitcher from "./index.ts";

const SORTS: Array<{ value: string; labelKey: string }> = [
    {value: "downloads", labelKey: "sortDownloads"},
    {value: "updated", labelKey: "sortUpdated"},
    {value: "alpha", labelKey: "sortAlpha"},
    {value: "released", labelKey: "sortReleased"}
];

function appendMenu(menu: Menu, ...items: Array<ReturnType<typeof menuItem>>): void {
    for (const item of items) {
        menu.addItem(item);
    }
}

export class BazaarDialog {
    private dialog: Dialog;
    private headerEl!: HTMLElement;
    private searchRowEl!: HTMLElement;
    private groupsEl!: HTMLElement;
    private hotkeysEl!: HTMLElement;
    private itemsEl!: HTMLElement;
    private searchInput: HTMLInputElement | null = null;
    private packages: IBazaarPackage[] = [];
    private installedNames = new Set<string>();
    private enabledNames = new Set<string>();
    private loading = true;
    private searchValue = "";
    private reopened = false;

    constructor(private plugin: QuickPluginSwitcher) {
        const {settings} = plugin;
        if (!settings.keepFilters) {
            settings.filtersComm = "all";
            settings.invertComm = false;
        }
        this.dialog = new Dialog({
            title: plugin.t("bazaarTitle"),
            content: `<div class="qps-dialog qps-dialog--bazaar"></div>`,
            width: "860px",
            height: "70vh",
            destroyCallback: () => {
                if (this.reopened) return;
                // Original behavior: closing the community browser returns to the switcher.
                import("./switcher.ts").then(({SwitcherDialog}) => new SwitcherDialog(plugin));
            }
        });
        const content = this.dialog.element.querySelector(".qps-dialog") as HTMLElement;
        this.headerEl = el("div", {cls: "qps-header"});
        this.searchRowEl = el("div", {cls: "qps-search-row"});
        this.groupsEl = el("div", {cls: "qps-groups"});
        this.hotkeysEl = el("div", {cls: "qps-hk"});
        this.itemsEl = el("div", {cls: "qps-items"});
        content.append(this.headerEl, this.searchRowEl, this.groupsEl, this.hotkeysEl, this.itemsEl);
        this.dialog.element.addEventListener("contextmenu", this.onContextMenu);
        void this.reload();
    }

    private t = (key: string, params?: Record<string, string | number>) => this.plugin.t(key, params);

    private async reload(): Promise<void> {
        this.loading = true;
        this.renderItems();
        try {
            const [packages, installed] = await Promise.all([getBazaarPackages(), getInstalledPackages()]);
            this.packages = packages;
            this.installedNames = new Set(installed.map((pkg) => pkg.name));
            this.enabledNames = new Set(installed.filter((pkg) => pkg.enabled).map((pkg) => pkg.name));
        } finally {
            this.loading = false;
            this.renderHeader();
            this.renderGroups();
            this.renderItems();
        }
    }

    private renderHeader(): void {
        const {settings} = this.plugin;
        this.headerEl.replaceChildren();
        const installedCount = this.installedNames.size;
        const filters = [
            {value: "all", label: `${this.t("filterAll")}(${this.packages.length})`},
            {value: "installed", label: `${this.t("filterInstalled")}(${installedCount})`},
            {value: "notInstalled", label: `${this.t("filterNotInstalled")}(${Math.max(0, this.packages.length - installedCount)})`},
            {value: "byGroup", label: this.t("filterByGroup")},
            {value: "hidden", label: this.t("filterHidden")},
            {value: "hasNote", label: this.t("filterHasNote")}
        ];
        this.headerEl.append(selectField(filters, settings.filtersComm, (value) => {
            settings.filtersComm = value;
            void saveSettings(this.plugin, settings);
            this.renderHeader();
            this.renderItems();
        }));

        if (settings.filtersComm === "byGroup") {
            const options = [{value: "SelectGroup", label: `${this.t("selectGroup")}(${this.packages.length})`}];
            for (let index = 1; index <= settings.numberOfGroupsComm; index++) {
                if (!pluginsInGroup(settings, index, true).length) continue;
                ensureCommGroup(settings, index);
                options.push({
                    value: `Group${index}`,
                    label: `${groupEmoji(index)}${groupName(settings, index, true, this.t)}`
                });
            }
            this.headerEl.append(selectField(options, settings.selectedGroupComm, (value) => {
                settings.selectedGroupComm = value;
                void saveSettings(this.plugin, settings);
                this.renderItems();
            }));
        }

        this.headerEl.append(selectField(
            SORTS.map((sort) => ({value: sort.value, label: this.t(sort.labelKey)})),
            settings.sortByComm,
            (value) => {
                settings.sortByComm = value;
                void saveSettings(this.plugin, settings);
                this.renderItems();
            }
        ));
        this.headerEl.append(switchField(settings.invertComm, (checked) => {
            settings.invertComm = checked;
            void saveSettings(this.plugin, settings);
            this.renderItems();
        }, this.t("invertSort")));

        this.headerEl.append(iconButton("iconQSave", this.t("saveList"), () => void this.saveInstalledList()));
        this.headerEl.append(iconButton("iconQUpload", this.t("installFromList"), (event) => this.showListMenu(event)));
    }

    private renderSearchRow(): void {
        this.searchRowEl.replaceChildren();
        this.searchInput = searchField({
            placeholder: this.t("searchBazaarPlaceholder"),
            cls: "qps-search-input",
            onInput: (value) => {
                this.searchValue = value;
                this.renderItems();
            }
        });
        this.searchRowEl.append(this.searchInput);
    }

    private renderGroups(): void {
        const {settings} = this.plugin;
        this.groupsEl.replaceChildren();
        for (let index = 1; index <= settings.numberOfGroupsComm; index++) {
            ensureCommGroup(settings, index);
            const group = settings.groupsComm[index];
            const container = el("span", {cls: "qps-group", attrs: {"data-index": String(index)}});
            container.append(el("span", {
                cls: "qps-group-circle",
                html: "&nbsp;",
                attrs: {style: `background-color:${groupColor(index)}`}
            }));
            container.append(el("span", {
                cls: "qps-group-name",
                text: groupName(settings, index, true, this.t),
                attrs: group.hidden ? {style: "text-decoration:line-through;opacity:.6"} : {}
            }));
            this.groupsEl.append(container);
        }
        this.groupsEl.append(el("span", {cls: "qps-groups-hint", text: this.t("bazaarHint")}));
    }

    private renderHotkeys(): void {
        this.hotkeysEl.replaceChildren();
        if (!this.plugin.settings.showHotKeys || !this.plugin.isDesktopLike) return;
        this.hotkeysEl.append(el("span", {html: this.t("bazaarHotkeysHint", {n: this.plugin.settings.numberOfGroupsComm})}));
    }

    private visiblePackages(): IBazaarPackage[] {
        const {settings} = this.plugin;
        let list = this.packages.filter((pkg) => {
            const haystack = `${pkg.preferredName || pkg.name} ${pkg.author} ${pkg.preferredDesc || ""}`;
            return this.searchValue.trim() === "" || haystack.toLowerCase().includes(this.searchValue.toLowerCase());
        });
        const installedFilter = [...this.installedNames];
        switch (settings.filtersComm) {
            case "installed":
                list = list.filter((pkg) => this.installedNames.has(pkg.name));
                break;
            case "notInstalled":
                list = list.filter((pkg) => !this.installedNames.has(pkg.name));
                break;
            case "byGroup": {
                const index = groupIndexOf(settings.selectedGroupComm);
                if (index > 0) {
                    list = list.filter((pkg) => commEntry(settings, pkg.name).groupCommInfo.groupIndices.includes(index));
                }
                break;
            }
            case "hidden":
                list = list.filter((pkg) => commEntry(settings, pkg.name).groupCommInfo.hidden);
                break;
            case "hasNote":
                list = list.filter((pkg) => commEntry(settings, pkg.name).hasNote);
                break;
            default:
                break;
        }
        void installedFilter;
        const invert = settings.invertComm ? -1 : 1;
        switch (settings.sortByComm) {
            case "updated":
                list = [...list].sort((a, b) => invert * ((b.updated || "").localeCompare(a.updated || "")));
                break;
            case "alpha":
                list = [...list].sort((a, b) => invert * (a.name.localeCompare(b.name)));
                break;
            case "released":
                list = [...list].sort((a, b) =>
                    invert * (this.packages.findIndex((pkg) => pkg.name === a.name) - this.packages.findIndex((pkg) => pkg.name === b.name)));
                break;
            default:
                list = [...list].sort((a, b) => invert * ((b.downloads || 0) - (a.downloads || 0)));
        }
        return list;
    }

    private renderItems(): void {
        if (this.loading) {
            this.itemsEl.replaceChildren(el("div", {cls: "qps-loading", text: this.t("loading")}));
            return;
        }
        const list = this.visiblePackages();
        this.itemsEl.replaceChildren();
        if (!list.length) {
            this.itemsEl.append(el("div", {cls: "qps-loading", text: this.t("noResults")}));
        }
        const fragment = document.createDocumentFragment();
        for (const pkg of list) {
            fragment.append(this.renderCard(pkg));
        }
        this.itemsEl.append(fragment);
        if (!this.searchRowEl.childElementCount) {
            this.renderSearchRow();
            this.renderHotkeys();
        }
    }

    private renderCard(pkg: IBazaarPackage): HTMLElement {
        const {settings} = this.plugin;
        const comm = commEntry(settings, pkg.name);
        const card = el("div", {cls: "qps-comm-card", attrs: {"data-name": pkg.name}});
        if (comm.groupCommInfo.hidden) card.classList.add("qps-comm-card--hidden");
        if (isUpdateIgnored(settings, pkg.name)) card.classList.add("qps-comm-card--ignored");

        const title = el("div", {cls: "qps-comm-title"});
        title.append(el("span", {
            cls: "qps-comm-name",
            html: highlightText(pkg.preferredName || pkg.name, this.searchValue)
        }));
        if (this.installedNames.has(pkg.name)) {
            title.append(el("span", {cls: "qps-badge qps-badge--installed", text: this.t("installedBadge")}));
            if (this.enabledNames.has(pkg.name)) {
                title.append(el("span", {cls: "qps-badge qps-badge--enabled", text: this.t("enabledBadge")}));
            }
        }
        if (comm.hasNote) {
            title.append(el("span", {cls: "qps-badge qps-badge--note", text: "📝"}));
        }
        card.append(title);

        card.append(el("div", {
            cls: "qps-comm-author",
            html: `${escapeHtml(this.t("by"))} ${highlightText(pkg.author, this.searchValue)}`
        }));

        const meta = el("div", {cls: "qps-comm-meta"});
        const circles = el("span", {cls: "qps-item-circles"});
        circles.innerHTML = circlesHtml(comm.groupCommInfo.groupIndices);
        meta.append(el("span", {cls: "qps-comm-downloads"}, el("span", {
            text: pkg.downloads !== undefined ? `⬇ ${formatNumber(pkg.downloads)}` : ""
        }), circles));
        if (pkg.updated) {
            meta.append(el("span", {cls: "qps-comm-updated", text: timeAgo(new Date(pkg.updated), this.t)}));
        }
        if (pkg.stars !== undefined) {
            meta.append(el("span", {cls: "qps-comm-stars", text: `★ ${pkg.stars}`}));
        }
        card.append(meta);

        card.append(el("div", {
            cls: "qps-comm-desc",
            html: highlightText(pkg.preferredDesc || "", this.searchValue)
        }));

        card.addEventListener("dblclick", () => this.showReadme(pkg));
        return card;
    }

    // ---------- actions ----------

    private openRepo(pkg: IBazaarPackage): void {
        if (!pkg.repoURL) return;
        window.open(pkg.repoURL, "_blank");
    }

    private async showReadme(pkg: IBazaarPackage): Promise<void> {
        const html = await getPackageREADME(pkg);
        if (!html) {
            showMessage(this.t("noReadmeFallback"), 3000);
            this.openRepo(pkg);
            return;
        }
        const installed = this.installedNames.has(pkg.name);
        showReadmeDialog({
            pkg,
            title: pkg.preferredName || pkg.name,
            html,
            labels: {
                by: this.t("by"),
                github: this.t("pluginRepo"),
                install: this.t("install"),
                enable: this.t("enable"),
                disable: this.t("disable"),
                uninstall: this.t("uninstall"),
                note: this.t("note"),
                copy: this.t("copy"),
                noReadme: this.t("noReadme")
            },
            onOpenRepo: () => this.openRepo(pkg),
            actions: {
                install: installed ? undefined : () => void this.installOne(pkg),
                enable: installed && !this.enabledNames.has(pkg.name)
                    ? () => void this.toggleOne(pkg, true) : undefined,
                disable: installed && this.enabledNames.has(pkg.name)
                    ? () => void this.toggleOne(pkg, false) : undefined,
                uninstall: installed ? () => void this.uninstallOne(pkg) : undefined,
                note: () => this.editNote(pkg),
                hasNote: commEntry(this.plugin.settings, pkg.name).hasNote
            }
        });
    }

    private editNote(pkg: IBazaarPackage): void {
        const comm = commEntry(this.plugin.settings, pkg.name);
        showNoteDialog({
            title: `${this.t("note")}: ${pkg.preferredName || pkg.name}`,
            note: comm.note || "",
            labels: {save: this.t("save"), remove: this.t("noteRemove")},
            onSave: async (note) => {
                comm.note = note;
                comm.hasNote = note.trim().length > 0;
                await saveSettings(this.plugin, this.plugin.settings);
                this.renderItems();
            },
            onDelete: async () => {
                comm.note = "";
                comm.hasNote = false;
                await saveSettings(this.plugin, this.plugin.settings);
                this.renderItems();
            }
        });
    }

    private async installOne(pkg: IBazaarPackage, enable = false): Promise<void> {
        showMessage(this.t("installing", {name: pkg.name}), 2000);
        const error = await installPackage(pkg);
        if (error) {
            showMessage(error, 3500, "error");
            return;
        }
        this.installedNames.add(pkg.name);
        showMessage(this.t("installedOne", {name: pkg.name}), 2500);
        if (enable) {
            await setPetalEnabled(pkg.name, true);
            this.enabledNames.add(pkg.name);
        }
        this.renderItems();
    }

    private async toggleOne(pkg: IBazaarPackage, enabled: boolean): Promise<void> {
        const error = await setPetalEnabled(pkg.name, enabled);
        if (error) {
            showMessage(error, 3500, "error");
            return;
        }
        if (enabled) this.enabledNames.add(pkg.name);
        else this.enabledNames.delete(pkg.name);
        this.renderItems();
    }

    private async uninstallOne(pkg: IBazaarPackage): Promise<void> {
        const error = await uninstallPackage(pkg.name);
        if (error) {
            showMessage(error, 3500, "error");
            return;
        }
        this.installedNames.delete(pkg.name);
        this.enabledNames.delete(pkg.name);
        showMessage(this.t("uninstalled", {name: pkg.name}), 2500);
        this.renderItems();
    }

    private async saveInstalledList(): Promise<void> {
        const list = [...this.installedNames].sort();
        const blob = new Blob([JSON.stringify(list, null, 2)], {type: "application/json"});
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(blob);
        anchor.download = `installed-plugins-${new Date().toISOString().slice(0, 10)}.json`;
        anchor.click();
        URL.revokeObjectURL(anchor.href);
        showMessage(this.t("listSaved"), 2500);
    }

    private showListMenu(event: MouseEvent): void {
        const menu = new Menu();
        menu.addItem({label: this.t("installFromList"), iconHTML: iconHtml("iconQUpload"), click: () => void this.installFromList(false)});
        menu.addItem({label: this.t("installEnableFromList"), iconHTML: iconHtml("iconQUpload"), click: () => void this.installFromList(true)});
        menu.open({x: event.clientX, y: event.clientY});
    }

    private async installFromList(enable: boolean): Promise<void> {
        showJsonListDialog({
            title: this.t("installFromList"),
            labels: {
                pickFile: this.t("pickFile"),
                jsonPlaceholder: this.t("jsonPlaceholder"),
                cancel: this.t("cancel"),
                confirm: this.t("confirm"),
                invalidJson: this.t("invalidJson")
            },
            onSubmit: async (names) => {
                const nameSet = new Set(names);
                const targets = this.packages.filter((pkg) => nameSet.has(pkg.name) && !this.installedNames.has(pkg.name));
                if (!targets.length) {
                    showMessage(this.t("nothingToInstall"), 2500);
                    return;
                }
                for (const pkg of targets) {
                    await this.installOne(pkg, enable);
                }
            }
        });
    }

    private onContextMenu = async (event: MouseEvent): Promise<void> => {
        const target = event.target as HTMLElement;
        const groupEl = target.closest(".qps-group") as HTMLElement | null;
        if (groupEl) {
            event.preventDefault();
            this.showGroupMenu(event, parseInt(groupEl.getAttribute("data-index") || "0", 10));
            return;
        }
        const cardEl = target.closest(".qps-comm-card") as HTMLElement | null;
        if (!cardEl) return;
        const pkg = this.packages.find((candidate) => candidate.name === cardEl.getAttribute("data-name"));
        if (!pkg) return;
        event.preventDefault();
        this.showItemMenu(event, pkg);
    };

    private showGroupMenu(event: MouseEvent, index: number): void {
        const {settings} = this.plugin;
        ensureCommGroup(settings, index);
        const inGroup = pluginsInGroup(settings, index, true);
        const menu = new Menu();
        appendMenu(menu,
            menuItem({
                label: this.t("installEnableInGroup"),
                disabled: !inGroup.length,
                click: () => void this.installGroup(inGroup, true)
            }),
            menuItem({
                label: this.t("installInGroup"),
                disabled: !inGroup.length,
                click: () => void this.installGroup(inGroup, false)
            }),
            menuItem({
                label: this.t("uninstallInGroup"),
                disabled: !inGroup.length,
                click: async () => {
                    for (const name of inGroup) {
                        const pkg = this.packages.find((candidate) => candidate.name === name);
                        if (pkg && this.installedNames.has(name)) {
                            await this.uninstallOne(pkg);
                        }
                    }
                }
            }),
            separatorItem(),
            menuItem({
                label: this.t("showHideGroup"),
                icon: settings.groupsComm[index].hidden ? "iconQEye" : "iconQEyeOff",
                click: async () => {
                    const inGroupNow = pluginsInGroup(settings, index, true);
                    if (!settings.groupsComm[index].hidden && !inGroupNow.length) {
                        showMessage(this.t("emptyGroup"), 2500);
                        return;
                    }
                    settings.groupsComm[index].hidden = !settings.groupsComm[index].hidden;
                    for (const name of Object.keys(settings.commPlugins)) {
                        const comm = settings.commPlugins[name];
                        comm.groupCommInfo.hidden = comm.groupCommInfo.groupIndices.some((i: number) => settings.groupsComm[i]?.hidden);
                    }
                    await saveSettings(this.plugin, settings);
                    this.renderGroups();
                    this.renderItems();
                }
            }),
            separatorItem(),
            menuItem({
                label: this.t("clearGroup"),
                icon: "iconQUserMinus",
                disabled: !inGroup.length,
                click: async () => {
                    removeGroupEverywhere(settings, index, true);
                    await saveSettings(this.plugin, settings);
                    this.renderGroups();
                    this.renderHeader();
                    this.renderItems();
                }
            })
        );
        menu.open({x: event.clientX, y: event.clientY});
    }

    private async installGroup(names: string[], enable: boolean): Promise<void> {
        for (const name of names) {
            const pkg = this.packages.find((candidate) => candidate.name === name);
            if (pkg && !this.installedNames.has(name)) {
                await this.installOne(pkg, enable);
            }
        }
    }

    private showItemMenu(event: MouseEvent, pkg: IBazaarPackage): void {
        const {settings} = this.plugin;
        const installed = this.installedNames.has(pkg.name);
        const enabled = this.enabledNames.has(pkg.name);
        const comm = commEntry(settings, pkg.name);
        const menu = new Menu();
        appendMenu(menu,
            menuItem({
                label: this.t("openReadme"),
                icon: "iconQNote",
                click: () => void this.showReadme(pkg)
            }),
            menuItem({
                label: this.t("pluginRepo"),
                icon: "iconQGithub",
                click: () => this.openRepo(pkg)
            }),
            separatorItem(),
            menuItem({
                label: this.t("install"),
                icon: "iconQDownload",
                disabled: installed,
                click: () => void this.installOne(pkg)
            }),
            menuItem({
                label: enabled ? this.t("disable") : this.t("enable"),
                icon: "iconQPower",
                disabled: !installed,
                click: () => void this.toggleOne(pkg, !enabled)
            }),
            menuItem({
                label: this.t("uninstall"),
                icon: "iconQTrash",
                disabled: !installed,
                click: () => void this.uninstallOne(pkg)
            }),
            separatorItem(),
            menuItem({
                label: this.t("note"),
                icon: "iconQNote",
                click: () => this.editNote(pkg)
            })
        );
        appendMenu(menu,
            separatorItem(),
            menuItem({
                label: this.t("addToGroup"),
                icon: "iconQUserPlus",
                submenu: this.groupSubMenu(comm.groupCommInfo.groupIndices, true)
            }),
            menuItem({
                label: this.t("removeFromGroup"),
                icon: "iconQUserMinus",
                submenu: this.groupSubMenu(comm.groupCommInfo.groupIndices, false)
            })
        );
        menu.open({x: event.clientX, y: event.clientY});
    }

    private groupSubMenu(indices: number[], add: boolean): Array<ReturnType<typeof menuItem>> {
        const {settings} = this.plugin;
        const items: Array<ReturnType<typeof menuItem>> = [];
        for (let index = 1; index <= settings.numberOfGroupsComm; index++) {
            ensureCommGroup(settings, index);
            if (add) {
                items.push(menuItem({
                    label: `${groupEmoji(index)} ${groupName(settings, index, true, this.t)}`,
                    disabled: indices.includes(index),
                    click: async () => {
                        indices.push(index);
                        await saveSettings(this.plugin, settings);
                        this.renderItems();
                    }
                }));
            } else {
                items.push(menuItem({
                    label: `${groupEmoji(index)} ${groupName(settings, index, true, this.t)}`,
                    disabled: !indices.includes(index),
                    click: async () => {
                        const at = indices.indexOf(index);
                        if (at !== -1) indices.splice(at, 1);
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
                disabled: !indices.length,
                click: async () => {
                    indices.length = 0;
                    await saveSettings(this.plugin, settings);
                    this.renderItems();
                }
            }));
        }
        return items;
    }
}

function iconHtml(iconId: string): string {
    return `<svg class="b3-menu__icon"><use href="#${iconId}"></use></svg>`;
}
