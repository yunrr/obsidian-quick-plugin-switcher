// DOM widget builders on top of SiYuan's built-in b3-* classes.
import {el, svgIcon} from "./utils.ts";

export function searchField(options: {
    placeholder?: string;
    value?: string;
    cls?: string;
    onInput?: (value: string) => void;
}): HTMLInputElement {
    const input = el("input", {
        cls: `b3-text-field ${options.cls || ""}`.trim(),
        attrs: {type: "text", placeholder: options.placeholder || ""}
    });
    input.value = options.value || "";
    input.oninput = () => options.onInput?.(input.value);
    return input;
}

export function selectField(options: Array<{ value: string; label: string }>, value: string, onChange: (value: string) => void): HTMLSelectElement {
    const select = el("select", {cls: "b3-select"});
    for (const option of options) {
        const optionEl = el("option", {text: option.label}) as HTMLOptionElement;
        optionEl.value = option.value;
        select.append(optionEl);
    }
    select.value = value;
    select.onchange = () => onChange(select.value);
    return select;
}

export function switchField(checked: boolean, onChange: (checked: boolean) => void, title?: string): HTMLInputElement {
    const input = el("input", {cls: "b3-switch", attrs: {type: "checkbox"}}) as HTMLInputElement;
    input.checked = checked;
    if (title) input.setAttribute("aria-label", title);
    input.onchange = () => onChange(input.checked);
    return input;
}

export function sliderField(options: {
    min: number;
    max: number;
    step?: number;
    value: number;
    title?: string;
    onInput: (value: number) => void;
}): HTMLInputElement {
    const input = el("input", {
        cls: "b3-slider",
        attrs: {
            type: "range",
            min: String(options.min),
            max: String(options.max),
            step: String(options.step || 1)
        }
    }) as HTMLInputElement;
    input.value = String(options.value);
    if (options.title) input.setAttribute("aria-label", options.title);
    input.oninput = () => options.onInput(parseInt(input.value, 10));
    return input;
}

export function iconButton(iconId: string, title: string, onClick: (event: MouseEvent) => void, cls = ""): HTMLButtonElement {
    const button = el("button", {cls: `b3-button b3-button--text qps-icon-btn ${cls}`.trim(), title}) as HTMLButtonElement;
    button.append(svgIcon(iconId));
    button.addEventListener("click", onClick);
    return button;
}

export function textButton(label: string, onClick: (event: MouseEvent) => void, cls = ""): HTMLButtonElement {
    const button = el("button", {cls: `b3-button b3-button--text ${cls}`.trim(), text: label}) as HTMLButtonElement;
    button.addEventListener("click", onClick);
    return button;
}

export function badge(label: string, cls: string): HTMLElement {
    return el("span", {cls: `qps-badge ${cls}`, text: label});
}
