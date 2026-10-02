// Reusable dialogs: confirm/prompt, plugin info, notes, README viewer, JSON list.
import {Dialog, Menu, confirm} from "siyuan";
import {el} from "./utils.ts";
import type {IBazaarPackage} from "./types.ts";

export function confirmAsync(title: string, text: string): Promise<boolean> {
    return new Promise((resolve) => {
        confirm(title, text, () => resolve(true), () => resolve(false));
    });
}

/** Single-line prompt. Resolves null when cancelled/destroyed. */
export function promptAsync(options: {
    title: string;
    label?: string;
    value?: string;
    placeholder?: string;
    type?: "text" | "number";
    onConfirmAsync?: (value: string) => Promise<boolean>;
}): Promise<string | null> {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value: string | null) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        const dialog = new Dialog({
            title: options.title,
            content: `<div class="qps-prompt"></div>`,
            width: "420px",
            destroyCallback: () => finish(null)
        });
        const content = dialog.element.querySelector(".qps-prompt") as HTMLElement;
        if (options.label) {
            content.append(el("label", {cls: "fn__block b3-label qps-prompt-label", text: options.label}));
        }
        const input = el("input", {
            cls: "b3-text-field fn__block",
            attrs: {type: options.type || "text", placeholder: options.placeholder || ""}
        }) as HTMLInputElement;
        input.value = options.value || "";
        content.append(input);
        const buttons = el("div", {cls: "qps-prompt-buttons"});
        const cancel = el("button", {cls: "b3-button b3-button--cancel", text: "Esc"}) as HTMLButtonElement;
        const ok = el("button", {cls: "b3-button b3-button--text", text: "Enter"}) as HTMLButtonElement;
        buttons.append(cancel, ok);
        content.append(buttons);

        const submit = async () => {
            const value = input.value;
            if (options.onConfirmAsync) {
                const keepOpen = !(await options.onConfirmAsync(value));
                if (keepOpen) return;
            }
            finish(value);
            dialog.destroy();
        };
        ok.addEventListener("click", submit);
        cancel.addEventListener("click", () => {
            finish(null);
            dialog.destroy();
        });
        dialog.bindInput(input, () => {
            void submit();
        });
        setTimeout(() => {
            input.focus();
            input.select();
        }, 50);
    });
}

/** Short description of an installed plugin (original DescriptionModal). */
export function showInfoDialog(options: {
    title: string;
    rows: Array<{ label: string; value: string; link?: string }>;
}): void {
    const dialog = new Dialog({
        title: options.title,
        content: `<div class="qps-info"></div>`,
        width: "520px"
    });
    const content = dialog.element.querySelector(".qps-info") as HTMLElement;
    for (const row of options.rows) {
        const line = el("div", {cls: "qps-info-row"});
        line.append(el("span", {cls: "qps-info-label", text: row.label}));
        if (row.link) {
            line.append(el("a", {text: row.value, attrs: {href: row.link, target: "_blank"}}));
        } else {
            line.append(el("span", {text: row.value}));
        }
        content.append(line);
    }
}

/** Multi-line note editor stored in plugin data (replaces the vault notes file). */
export function showNoteDialog(options: {
    title: string;
    note: string;
    labels: { save: string; remove: string };
    onSave: (note: string) => Promise<void>;
    onDelete: () => Promise<void>;
}): void {
    const dialog = new Dialog({
        title: options.title,
        content: `<div class="qps-note"></div>`,
        width: "620px",
        height: "480px",
        destroyCallback: undefined
    });
    const content = dialog.element.querySelector(".qps-note") as HTMLElement;
    const textarea = el("textarea", {
        cls: "b3-text-field fn__block qps-note-textarea",
        attrs: {placeholder: ""}
    }) as HTMLTextAreaElement;
    textarea.value = options.note || "";
    const buttons = el("div", {cls: "qps-prompt-buttons"});
    const remove = el("button", {cls: "b3-button b3-button--cancel", text: options.labels.remove}) as HTMLButtonElement;
    const save = el("button", {cls: "b3-button b3-button--text", text: options.labels.save}) as HTMLButtonElement;
    buttons.append(remove, save);
    content.append(textarea, buttons);
    save.addEventListener("click", async () => {
        await options.onSave(textarea.value);
        dialog.destroy();
    });
    remove.addEventListener("click", async () => {
        await options.onDelete();
        dialog.destroy();
    });
    setTimeout(() => textarea.focus(), 50);
}

export interface IReadmeActions {
    install?: () => void;
    enable?: () => void;
    disable?: () => void;
    uninstall?: () => void;
    note?: () => void;
    hasNote?: boolean;
}

/** README viewer for a bazaar package (original ReadMeModal). */
export function showReadmeDialog(options: {
    pkg: IBazaarPackage;
    title: string;
    html: string | null;
    actions?: IReadmeActions;
    labels: Record<string, string>;
    onOpenRepo: () => void;
}): Dialog {
    const dialog = new Dialog({
        title: options.title,
        content: `<div class="qps-readme"></div>`,
        width: "800px",
        height: "80vh"
    });
    const content = dialog.element.querySelector(".qps-readme") as HTMLElement;
    const head = el("div", {cls: "qps-readme-head"});
    head.append(el("div", {cls: "qps-readme-author", text: `${options.labels.by}: ${options.pkg.author}`}));
    const buttons = el("div", {cls: "qps-readme-buttons"});
    const repoBtn = el("button", {cls: "b3-button b3-button--text", text: options.labels.github}) as HTMLButtonElement;
    repoBtn.addEventListener("click", () => options.onOpenRepo());
    buttons.append(repoBtn);
    const actions = options.actions;
    if (actions?.install) {
        const installBtn = el("button", {cls: "b3-button b3-button--text", text: options.labels.install}) as HTMLButtonElement;
        installBtn.addEventListener("click", () => {
            actions.install!();
            installBtn.remove();
        });
        buttons.append(installBtn);
    }
    if (actions?.enable) {
        const enableBtn = el("button", {cls: "b3-button b3-button--text", text: options.labels.enable}) as HTMLButtonElement;
        enableBtn.addEventListener("click", () => {
            actions.enable!();
            enableBtn.remove();
        });
        buttons.append(enableBtn);
    }
    if (actions?.disable) {
        const disableBtn = el("button", {cls: "b3-button b3-button--text", text: options.labels.disable}) as HTMLButtonElement;
        disableBtn.addEventListener("click", () => actions.disable!());
        buttons.append(disableBtn);
    }
    if (actions?.uninstall) {
        const uninstallBtn = el("button", {cls: "b3-button b3-button--text", text: options.labels.uninstall}) as HTMLButtonElement;
        uninstallBtn.addEventListener("click", () => {
            actions.uninstall!();
            uninstallBtn.remove();
        });
        buttons.append(uninstallBtn);
    }
    if (actions?.note) {
        const noteBtn = el("button", {cls: "b3-button b3-button--text qps-note-btn", text: options.labels.note}) as HTMLButtonElement;
        if (actions.hasNote) noteBtn.classList.add("qps-has-note");
        noteBtn.addEventListener("click", () => actions.note!());
        buttons.append(noteBtn);
    }
    head.append(buttons);
    content.append(head);

    const body = el("div", {cls: "qps-readme-body markdown-body"});
    if (options.html) {
        body.innerHTML = options.html;
    } else {
        body.append(el("p", {text: options.labels.noReadme}));
    }
    content.append(body);

    // context menu with copy for the selected text
    content.addEventListener("contextmenu", (event: MouseEvent) => {
        const selection = window.getSelection()?.toString();
        if (!selection) return;
        event.preventDefault();
        const menu = new Menu();
        menu.addItem({
            label: options.labels.copy,
            click: async () => {
                await navigator.clipboard.writeText(selection);
            }
        });
        menu.open({x: event.clientX, y: event.clientY});
    });
    return dialog;
}

/** Paste-or-pick a JSON list of plugin names (original installFromList). */
export function showJsonListDialog(options: {
    title: string;
    labels: Record<string, string>;
    onSubmit: (names: string[]) => Promise<void>;
}): void {
    const dialog = new Dialog({
        title: options.title,
        content: `<div class="qps-jsonlist"></div>`,
        width: "560px",
        height: "480px"
    });
    const content = dialog.element.querySelector(".qps-jsonlist") as HTMLElement;
    const fileInput = el("input", {attrs: {type: "file", accept: ".json,application/json"}}) as HTMLInputElement;
    fileInput.style.display = "none";
    const pick = el("button", {cls: "b3-button b3-button--text", text: options.labels.pickFile}) as HTMLButtonElement;
    pick.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            textarea.value = String(reader.result || "");
        };
        reader.readAsText(file);
    });
    const textarea = el("textarea", {
        cls: "b3-text-field fn__block qps-jsonlist-textarea",
        attrs: {placeholder: options.labels.jsonPlaceholder}
    }) as HTMLTextAreaElement;
    const buttons = el("div", {cls: "qps-prompt-buttons"});
    const cancel = el("button", {cls: "b3-button b3-button--cancel", text: options.labels.cancel}) as HTMLButtonElement;
    const ok = el("button", {cls: "b3-button b3-button--text", text: options.labels.confirm}) as HTMLButtonElement;
    buttons.append(cancel, ok);
    content.append(el("div", {cls: "qps-jsonlist-file"}, pick, fileInput), textarea, buttons);

    cancel.addEventListener("click", () => dialog.destroy());
    ok.addEventListener("click", async () => {
        const names = parsePluginList(textarea.value);
        if (!names) {
            alert(options.labels.invalidJson);
            return;
        }
        dialog.destroy();
        await options.onSubmit(names);
    });
    setTimeout(() => textarea.focus(), 50);
}

/** Accepts ["name", ...] or [{"name": "name", ...}, ...]. Returns null when invalid. */
export function parsePluginList(text: string): string[] | null {
    try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed)) return null;
        const names: string[] = [];
        for (const item of parsed) {
            if (typeof item === "string") {
                names.push(item);
            } else if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
                names.push((item as { name: string }).name);
            } else {
                return null;
            }
        }
        return names;
    } catch {
        return null;
    }
}
