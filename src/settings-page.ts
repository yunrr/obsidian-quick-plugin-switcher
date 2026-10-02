// Plugin settings page (port of the original QPSSettingTab).
import {Setting} from "siyuan";
import {confirmAsync} from "./dialogs.ts";
import {saveSettings} from "./storage.ts";
import {sliderField, switchField} from "./ui.ts";
import {el} from "./utils.ts";
import type {IIgnoredUpdate} from "./types.ts";
import type QuickPluginSwitcher from "./index.ts";

export function openSettingsPage(plugin: QuickPluginSwitcher): void {
    const page = new Setting({
        width: "600px",
        height: "560px",
        confirmCallback: () => {
            void saveSettings(plugin, plugin.settings);
        }
    });

    const block = (title: string, description: string, control: HTMLElement): HTMLElement => {
        const wrap = el("div", {cls: "qps-setting-row"});
        wrap.append(el("div", {cls: "qps-setting-text"},
            el("div", {cls: "qps-setting-title", text: title}),
            el("div", {cls: "qps-setting-desc", text: description})
        ), control);
        return wrap;
    };

    const {settings} = plugin;

    const groupSlider = (comm: boolean): HTMLInputElement => {
        const key = comm ? "numberOfGroupsComm" : "numberOfGroups";
        const slider = sliderField({
            min: 1,
            max: 6,
            value: settings[key],
            onInput: async (value) => {
                const applied = await handleGroupCount(plugin, value, comm);
                if (!applied) {
                    slider.value = String(settings[key]);
                }
            }
        });
        return slider;
    };

    page.addItem({
        title: plugin.t("settingGroups"),
        description: plugin.t("settingGroupsHint"),
        actionElement: groupSlider(false)
    });

    page.addItem({
        title: plugin.t("settingGroupsComm"),
        description: plugin.t("settingGroupsHint"),
        actionElement: groupSlider(true)
    });

    page.addItem({
        title: plugin.t("settingHotkeys"),
        description: plugin.t("settingHotkeysHint"),
        actionElement: switchField(settings.showHotKeys, (checked) => {
            settings.showHotKeys = checked;
            void saveSettings(plugin, settings);
        })
    });

    page.addItem({
        title: plugin.t("settingKeepFilters"),
        description: plugin.t("settingKeepFiltersHint"),
        actionElement: switchField(settings.keepFilters, (checked) => {
            settings.keepFilters = checked;
            void saveSettings(plugin, settings);
        })
    });

    // Ignored updates registry: entries are added from the switcher context
    // menu; the settings page lists every entry and is the only removal point.
    const ignoredBlock = el("div", {cls: "qps-ignored"});
    ignoredBlock.append(el("div", {cls: "qps-setting-title", text: `${plugin.t("settingIgnored")} (${settings.ignoredUpdates.length})`}));
    if (!settings.ignoredUpdates.length) {
        ignoredBlock.append(el("div", {cls: "qps-setting-desc", text: plugin.t("noIgnored")}));
    }
    const displayName = (entry: IIgnoredUpdate): string =>
        settings.installed[entry.id] ? entry.id : entry.name || entry.id;
    [...settings.ignoredUpdates]
        .sort((a, b) => displayName(a).localeCompare(displayName(b)))
        .forEach((entry) => {
            const row = el("div", {cls: "qps-ignored-row"});
            row.append(el("span", {cls: "qps-ignored-name", text: displayName(entry)}));
            row.append(el("span", {cls: "qps-ignored-id", text: entry.id}));
            const remove = el("button", {cls: "b3-button b3-button--text", text: plugin.t("removeIgnored")}) as HTMLButtonElement;
            remove.addEventListener("click", async () => {
                settings.ignoredUpdates = settings.ignoredUpdates.filter((candidate) => candidate.id !== entry.id);
                await saveSettings(plugin, settings);
                remove.closest(".qps-ignored-row")?.remove();
            });
            row.append(remove);
            ignoredBlock.append(row);
        });

    page.addItem({
        title: plugin.t("settingIgnored"),
        description: plugin.t("settingIgnoredHint"),
        direction: "column",
        actionElement: ignoredBlock
    });

    page.addItem({
        title: plugin.t("settingAbout"),
        description: plugin.t("settingAboutHint"),
        actionElement: el("span", {cls: "qps-about", text: `v${plugin.versionText()}`})
    });

    page.open(plugin.t("title"));
}

/** Reducing the group count strips higher indices, mirroring the original behavior. */
async function handleGroupCount(plugin: QuickPluginSwitcher, value: number, comm: boolean): Promise<boolean> {
    const {settings} = plugin;
    const key = comm ? "numberOfGroupsComm" : "numberOfGroups";
    if (value < settings[key]) {
        const confirmed = await confirmAsync(plugin.t("title"), plugin.t("reduceGroupsConfirm"));
        if (!confirmed) return false;
        const strip = (indices: number[]) => indices.filter((index) => index <= value);
        if (comm) {
            for (const name of Object.keys(settings.commPlugins)) {
                settings.commPlugins[name].groupCommInfo.groupIndices = strip(settings.commPlugins[name].groupCommInfo.groupIndices);
            }
        } else {
            for (const name of Object.keys(settings.installed)) {
                settings.installed[name].groupInfo.groupIndices = strip(settings.installed[name].groupInfo.groupIndices);
            }
        }
    }
    settings[key] = value;
    await saveSettings(plugin, settings);
    return true;
}
