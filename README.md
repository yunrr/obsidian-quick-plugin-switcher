# Quick Plugin Switcher (SiYuan)

![icon](icon.png)

A SiYuan notebook plugin for quickly managing installed plugins: toggle, group, delay, bulk disable/enable and update checks.

This is a port of the Obsidian plugin [Quick Plugin Switcher](https://github.com/3C0D/obsidian-quick-plugin-switcher) by **3C0D** (MIT), re-implemented on the SiYuan plugin API.

## Features

### Switcher dialog (installed plugins)

- Open from the top-bar icon or the command palette ("Open Quick Plugin Switcher").
- Every installed plugin with a live enable/disable switch — changes apply instantly in **all** open windows (no restart needed).
- Filters: All / Enabled / Disabled / Enabled First / Most Switched / By Group / Hidden, with counts.
- Search by plugin name, optionally also by author.
- Up to 6 colored groups: assign via the item context menu, or hover a row and press `1`-`6`; remove with `0`/`Del`. Rename groups by double-clicking them; filter by group; hide group members.
- "Most switched" counter with reset, to see which plugins you toggle the most.
- Power menu: disable **all** plugins at once (the previously enabled set is remembered) and re-enable them later, or skip the re-enable. Same toggle works per group.
- Delayed start: double-click a plugin name (or a group circle for a whole group) to set a delay in seconds; at the next startup the plugin is unloaded and re-enabled after the delay.
- Update check: scans the plugin bazaar for new versions, marks plugins with updates, batch-updates them, and supports a persistent **ignored updates** registry (add via the item context menu, remove in settings).
- Per-plugin context menu: open the plugin folder (desktop), short info, repository, plugin settings, delayed start, ignore updates, update, uninstall, add/remove a command-palette toggle command, group management.
- Keyboard shortcuts while hovering a row: `1`-`6`, `0`/`Del`, `f` (folder), `g` (repo), `s` (settings), `i` (info).

### Bazaar dialog (community catalog)

- Browse the SiYuan plugin bazaar with download counts, last update time and stars.
- Search (name/author/description), sort by downloads/last update/alpha/release date, invert the order.
- Filters: All / Installed / Not Installed / By Group / Hidden / With Note.
- Install, enable/disable, uninstall; groups work here too; per-plugin notes stored inside the plugin data.
- Double-click a card to read its README (rendered through the bazaar API; falls back to opening the repository).
- Save the installed plugin list as a JSON file, or install from such a list (file or paste), optionally enabling after install.

### Settings

- Number of groups for both dialogs (1-6, with confirmation when reducing).
- Show/hide the hotkeys hint lines.
- Keep filter dropdown values between openings.
- Manage the ignored-updates registry.

## Differences from the Obsidian version

A few Obsidian-specific features have no SiYuan equivalent and were dropped:

- **Run on Desktop/Mobile targeting** — in SiYuan, frontend compatibility is declared by each plugin's own manifest and cannot be overridden externally. Enable/disable remains fully available.
- **Jump to a plugin's hotkeys settings** — SiYuan does not expose keymap navigation to plugins. Per-plugin toggle commands still exist ("Add toggle command").
- **Translate selected text** — the original depended on the obsidian-translate plugin; there is no equivalent dependency in SiYuan.
- **Install from another vault** — replaced by "install from a JSON list" (the portable equivalent).
- Notes attached to bazaar plugins are stored in the plugin's own data instead of a vault note file.

## Installation

### From the marketplace

Search for "Quick Plugin Switcher" in SiYuan's marketplace (once published).

### Manual install

1. `npm install && npm run build`
2. Copy the generated `dist/` folder to `<workspace>/data/plugins/quick-plugin-switcher/`
3. Restart SiYuan and enable the plugin in Settings → Marketplace → Plugins.

## Development

```shell
npm install
npm run dev     # watch mode, outputs to dist/
npm run build   # typecheck + production build
```

## License

MIT — original Obsidian plugin by 3C0D, SiYuan port by yun.
