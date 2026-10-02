// Small shared helpers: fuzzy search, formatting, DOM construction, debounce.
import type {IMenu} from "siyuan";

export type Translation = (key: string, params?: Record<string, string | number>) => string;

/** Case-insensitive in-order subsequence search; returns match ranges for highlighting. */
export function fuzzyMatch(text: string, query: string): Array<[number, number]> | null {
    if (!query.trim()) return [];
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase().trim();
    const matches: Array<[number, number]> = [];
    let cursor = 0;
    for (const char of lowerQuery) {
        const index = lowerText.indexOf(char, cursor);
        if (index === -1) return null;
        if (matches.length && matches[matches.length - 1][1] === index) {
            matches[matches.length - 1][1] = index + 1;
        } else {
            matches.push([index, index + 1]);
        }
        cursor = index + 1;
    }
    return matches;
}

export function matchesFuzzy(text: string, query: string): boolean {
    return query.trim() === "" || fuzzyMatch(text, query) !== null;
}

/** Wraps fuzzy-matched ranges of text in <span class="qps-highlighted"> (HTML-escaped). */
export function highlightText(text: string, query: string): string {
    const escaped = escapeHtml(text);
    const matches = fuzzyMatch(text, query);
    if (!matches || !matches.length) return escaped;
    let result = "";
    let lastIndex = 0;
    for (const [start, end] of matches) {
        result += escapeHtml(text.slice(lastIndex, start));
        result += `<span class="qps-highlighted">${escapeHtml(text.slice(start, end))}</span>`;
        lastIndex = end;
    }
    result += escapeHtml(text.slice(lastIndex));
    return result;
}

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function formatNumber(num: number, precision = 1): string {
    const units: Array<{suffix: string; threshold: number}> = [
        {suffix: "T", threshold: 1e12},
        {suffix: "G", threshold: 1e9},
        {suffix: "M", threshold: 1e6},
        {suffix: "K", threshold: 1e3}
    ];
    const unit = units.find((item) => Math.abs(num) >= item.threshold);
    if (!unit) return num.toString();
    const value = num / unit.threshold;
    return (unit.suffix === "" ? value : value.toFixed(precision)) + unit.suffix;
}

export function timeAgo(date: Date, t: Translation): string {
    if (isNaN(date.getTime())) return "";
    const delta = Math.abs(Date.now() - date.getTime()) / 1000;
    const ranges = [
        {key: "year", seconds: 86400 * 365},
        {key: "month", seconds: 86400 * 30},
        {key: "day", seconds: 86400},
        {key: "hour", seconds: 3600},
        {key: "minute", seconds: 60}
    ];
    for (const range of ranges) {
        const value = Math.floor(delta / range.seconds);
        if (value >= 1) {
            return t("updatedAgo", {n: value, unit: t(`ago_${range.key}`)});
        }
    }
    return t("updatedAgo", {n: "", unit: t("ago_now")});
}

/** Compares dot-separated versions; returns >0 if a > b. */
export function compareVersions(a: string, b: string): number {
    const pa = (a || "0").split(".").map((part) => parseInt(part, 10) || 0);
    const pb = (b || "0").split(".").map((part) => parseInt(part, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

export function debounce<T extends (...args: any[]) => void>(fn: T, wait: number): T {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return ((...args: any[]) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), wait);
    }) as T;
}

export interface IElementOptions {
    cls?: string;
    text?: string;
    html?: string;
    attrs?: Record<string, string>;
    title?: string;
}

export function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    options: IElementOptions = {},
    ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    if (options.cls) element.className = options.cls;
    if (options.text !== undefined) element.textContent = options.text;
    if (options.html !== undefined) element.innerHTML = options.html;
    if (options.title !== undefined) element.setAttribute("aria-label", options.title);
    if (options.attrs) {
        for (const [key, value] of Object.entries(options.attrs)) {
            element.setAttribute(key, value);
        }
    }
    for (const child of children) {
        if (child === null || child === undefined) continue;
        element.append(child instanceof Node ? child : document.createTextNode(child));
    }
    return element;
}

export function svgIcon(iconId: string, cls?: string): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", cls ? `b3-menu__icon ${cls}` : "b3-menu__icon");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#${iconId}`);
    svg.append(use);
    return svg;
}

export function menuItem(options: {
    label: string;
    icon?: string;
    disabled?: boolean;
    checked?: boolean;
    danger?: boolean;
    click?: (event: MouseEvent) => void | Promise<void>;
    submenu?: IMenu[];
}): IMenu {
    const item: IMenu = {
        label: options.label,
        click: options.click as IMenu["click"],
        submenu: options.submenu,
        disabled: options.disabled,
        current: options.checked
    };
    if (options.icon) item.iconHTML = `<svg class="b3-menu__icon"><use href="#${options.icon}"></use></svg>`;
    return item;
}

export function separatorItem(): IMenu {
    return {type: "separator"};
}
