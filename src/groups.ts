// Group (tag) helpers shared by the switcher and bazaar dialogs.
import type {IQPSSettings} from "./types.ts";

export const GROUP_EMOJIS = ["🟡", "🔵", "🔴", "⚪️", "🟣", "🟢"];
export const GROUP_COLORS = ["#FFD700", "#0000FF", "#FF0000", "#FFFFFF", "#800080", "#00FF00"];

export function groupEmoji(index: number): string {
    return GROUP_EMOJIS[index - 1] || "";
}

export function groupColor(index: number): string {
    return GROUP_COLORS[index - 1] || "transparent";
}

export function groupName(settings: IQPSSettings, index: number, comm: boolean, t: (key: string, params?: Record<string, string | number>) => string): string {
    const stored = comm ? settings.groupsComm[index]?.name : settings.groups[index]?.name;
    return stored || t("groupN", {n: index});
}

/** Stacked colored circles shown next to a plugin name (1-2 groups = 1 row, etc.). */
export function circlesHtml(indices: number[]): string {
    if (!indices.length) return "";
    const rows: number[][] = [];
    if (indices.length <= 2) {
        rows.push(indices);
    } else if (indices.length <= 4) {
        rows.push(indices.slice(0, 2), indices.slice(2));
    } else {
        rows.push(indices.slice(0, 2), indices.slice(2, 4), indices.slice(4));
    }
    return rows.map((row) => {
        let background = "";
        if (row.length === 2) {
            background = `background: linear-gradient(90deg, ${groupColor(row[0])} 50%, ${groupColor(row[1])} 50%);`;
        } else {
            background = `background: ${groupColor(row[0])};`;
        }
        return `<span class="qps-item-circle" style="${background}">&nbsp;</span>`;
    }).join("");
}

export function groupIndexOf(key: string): number {
    if (key === "SelectGroup") return 0;
    return parseInt(key.slice(-1), 10) || 0;
}

export function pluginsInGroup(settings: IQPSSettings, index: number, comm: boolean): string[] {
    if (comm) {
        return Object.keys(settings.commPlugins)
            .filter((name) => settings.commPlugins[name].groupCommInfo.groupIndices.includes(index));
    }
    return Object.keys(settings.installed)
        .filter((name) => settings.installed[name].groupInfo.groupIndices.includes(index));
}

export function groupIsEmpty(settings: IQPSSettings, index: number, comm: boolean): boolean {
    return pluginsInGroup(settings, index, comm).length === 0;
}

export function removeGroupEverywhere(settings: IQPSSettings, index: number, comm: boolean): boolean {
    let removed = false;
    if (comm) {
        for (const name of Object.keys(settings.commPlugins)) {
            const indices = settings.commPlugins[name].groupCommInfo.groupIndices;
            const at = indices.indexOf(index);
            if (at !== -1) {
                indices.splice(at, 1);
                removed = true;
            }
        }
        if (settings.groupsComm[index]?.hidden) settings.groupsComm[index].hidden = false;
    } else {
        for (const name of Object.keys(settings.installed)) {
            const indices = settings.installed[name].groupInfo.groupIndices;
            const at = indices.indexOf(index);
            if (at !== -1) {
                indices.splice(at, 1);
                removed = true;
            }
        }
        if (settings.groups[index]?.hidden) settings.groups[index].hidden = false;
    }
    return removed;
}
