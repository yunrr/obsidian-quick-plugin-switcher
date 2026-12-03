import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { strToU8, zipSync } from 'fflate';

// Bundle the real consumers together: only Obsidian's host API is replaced.
// Keep all generated files inside the ignored project directory, never a vault.
fs.mkdirSync(path.resolve('_tmp'), { recursive: true });
const outputDir = fs.mkdtempSync(path.resolve('_tmp/ignored-updates-'));
const outfile = path.join(outputDir, 'harness.cjs');
const mockObsidian = `
export const Platform = { isDesktop: false, isMobile: true, isMacOS: false };
export const normalizePath = p => p.replaceAll('\\\\', '/');
export class Notice {
  constructor(message) { globalThis.__ignoredTest.notices.push(message); }
  hide() {}
  setMessage() {}
}
export class Menu {
  constructor() { this.items = []; }
  addItem(cb) { const item = new MenuItem(); this.items.push(item); cb(item); return this; }
  addSeparator() { return this; }
  showAtMouseEvent() { globalThis.__ignoredTest.menu = this; }
  showAtPosition() { globalThis.__ignoredTest.menu = this; }
}
export class MenuItem {
  setTitle(v) { this.title = v; return this; }
  setIcon() { return this; }
  setWarning() { return this; }
  setChecked(v) { this.checked = v; return this; }
  setDisabled(v) { this.disabled = v; return this; }
  onClick(fn) { this.click = fn; return this; }
  setSubmenu() { return new Menu(); }
}
export class ButtonComponent {
  constructor() { this.buttonEl = { addEventListener: (_, fn) => globalThis.__ignoredTest.openUpdates = fn }; }
  setIcon() { return this; }
  setCta() { return this; }
  setClass() { return this; }
  setTooltip() { return this; }
}
export class Setting {
  constructor() { globalThis.__ignoredTest.settings.push(this); }
  setName(v) { this.name = v; return this; }
  setDesc(v) { this.desc = v; return this; }
  setHeading() { return this; }
  addExtraButton(cb) {
    const button = { setIcon() { return this; }, setTooltip() { return this; }, onClick: fn => { this.remove = fn; return button; } };
    cb(button); return this;
  }
}
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.savedData = null; }
  async loadData() { return structuredClone(this.savedData); }
  async saveData(data) { this.savedData = structuredClone(data); }
}
export class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = {}; } }
export class Modal {}
export class FileSystemAdapter {}
export class SuggestModal {}
export class TextComponent {}
export class DropdownComponent {}
export class ToggleComponent {}
export class Component {}
export class Scope {}
export class AbstractInputSuggest {}
export class TFolder {}
export const MarkdownRenderer = {};
export function setIcon() {}
export function setTooltip() {}
export const debounce = fn => fn;
export const prepareSimpleSearch = () => () => null;
export const prepareFuzzySearch = () => () => null;
export const requestUrl = opts => globalThis.__ignoredTest.request(typeof opts === 'string' ? opts : opts.url);
`;
fs.mkdirSync(path.dirname(outputDir), { recursive: true });
await build({
	stdin: {
		contents: `export { default as QuickPluginSwitcher } from './src/main.ts';
export * from './src/plugin_updates.ts';
export { contextMenuQPS } from './src/context_menus.ts';
export { handleClick } from './src/modal_components.ts';
export { QPSSettingTab } from './src/settings.ts';
export { isUnofficialPlugin, uninstallPluginAndClearSource, withPluginOperation } from './src/modal_utils.ts';`,
		resolveDir: process.cwd()
	},
	outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
	plugins: [{
		name: 'obsidian-host-stub',
		setup(builder) {
			builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'mock' }));
			builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: mockObsidian, loader: 'js' }));
		}
	}]
});

interface MenuEntry {
	title: string;
	disabled?: boolean;
	checked?: boolean;
	click: () => Promise<void>;
}
interface SettingsEntry { name: string; desc: string; remove: () => Promise<void> }
const state = {
	notices: [] as string[],
	menu: { items: [] as MenuEntry[] },
	settings: [] as SettingsEntry[],
	openUpdates: (_event: unknown): void => {},
	request: async (_url: string): Promise<unknown> => { throw new Error('Unexpected network request'); }
};
(globalThis as unknown as { __ignoredTest: typeof state }).__ignoredTest = state;
(globalThis as unknown as { MouseEvent: unknown }).MouseEvent = class MouseEvent {};
const api = await import(pathToFileURL(outfile).href);
let passed = 0;
const test = async (name: string, run: () => Promise<void>): Promise<void> => {
	await run();
	passed++;
	console.log(`✓ ${name}`);
};
const manifest = (id: string, version = '1.0.0') => ({
	id, name: id, version, minAppVersion: '1.0.0', description: '', author: 'Fixture', dir: `plugins/${id}`
});

async function fixture() {
	const requests: string[] = [];
	const installs: string[] = [];
	let onRequest = (_url: string): void => {};
	const app = {
		isMobile: true,
		vault: { adapter: { exists: async () => false, getFullPath: (p: string) => p } },
		commands: { commands: {} },
		setting: { openTabById: () => null },
		plugins: {
			manifests: { official: manifest('official'), unofficial: manifest('unofficial'), 'quick-plugin-switcher': manifest('quick-plugin-switcher') } as Record<string, ReturnType<typeof manifest>>,
			getPlugin: () => null,
			getPluginFolder: () => 'plugins',
			uninstallPlugin: async (id: string) => { delete app.plugins.manifests[id]; },
			installPlugin: async (_repo: string, _tag: string, value: ReturnType<typeof manifest>) => {
				installs.push(value.id);
				app.plugins.manifests[value.id] = value;
			}
		}
	};
	const plugin = new api.QuickPluginSwitcher(app, { id: 'quick-plugin-switcher', version: '9.4.0' });
	plugin.savedData = { ignoredUpdates: [
		{ id: 'official', name: 'Zed saved name' },
		{ id: 'unofficial', name: 'Unofficial saved name' },
		{ id: 'absent', name: 'Alpha uninstalled' }
	] };
	await plugin.loadSettings();
	await plugin.installedUpdate();
	plugin.settings.plugins = ['official'];
	plugin.settings.commPlugins = { official: { ...manifest('official'), repo: 'fixture/official', groupCommInfo: { hidden: false, groupIndices: [] }, downloads: 0, updated: 0, hasNote: false } };
	plugin.settings.unofficialPluginRepos.unofficial = 'fixture/unofficial';
	plugin.ensureCatalog = async () => {};
	const modal = { plugin, app, modalKind: 'installed', onOpen: async () => {}, containerEl: { isConnected: false }, close: () => {} };
	state.notices = [];
	state.settings = [];
	state.request = async (url: string) => {
		requests.push(url);
		onRequest(url);
		let json: unknown = {};
		if (url.includes('manifest.json')) {
			const id = url.includes('/unofficial/') ? 'unofficial' : 'official';
			json = manifest(id, '2.0.0');
		} else if (url.includes('/releases/latest')) {
			json = { tag_name: '2.0.0', draft: false, prerelease: false, assets: [] };
		}
		return { status: 200, json, headers: {}, text: JSON.stringify(json) };
	};
	const updatesMenu = (): MenuEntry[] => {
		api.Check4UpdatesButton(modal, {});
		state.openUpdates({});
		return state.menu.items;
	};
	const action = (title: string): MenuEntry => {
		const entry = updatesMenu().find((item) => item.title.startsWith(title));
		assert.ok(entry, `Missing action: ${title}`);
		return entry;
	};
	const ignore = (id: string): void => {
		plugin.settings.ignoredUpdates.push({ id, name: id });
	};
	return { app, plugin, modal, requests, installs, updatesMenu, action, ignore,
		setOnRequest(fn: (url: string) => void) { onRequest = fn; } };
}

await test('legacy id/name entries survive real save, reload, uninstall and reinstall', async () => {
	const f = await fixture();
	await f.plugin.saveSettings();
	await f.plugin.loadSettings();
	assert.equal(f.plugin.settings.ignoredUpdates.length, 3);
	assert.equal(await api.uninstallPluginAndClearSource(f.modal, 'official'), true);
	assert.equal(f.plugin.settings.installed.official, undefined);
	await f.plugin.loadSettings();
	assert.deepEqual(f.plugin.settings.ignoredUpdates[0], { id: 'official', name: 'Zed saved name' });
	f.app.plugins.manifests.official = manifest('official');
	await f.plugin.installedUpdate();
	await api.updatePlugin(f.modal, f.plugin.settings.installed.official, f.plugin.settings.commPlugins);
	assert.equal(f.requests.length, 0);
	assert.equal(f.installs.length, 0);
});

for (const kind of ['official', 'unofficial']) {
	await test(`${kind} scan skips ignored entries without requests and clears stale pending flags`, async () => {
		const f = await fixture();
		f.plugin.settings.installed[kind].toUpdate = true;
		await f.action(`Search for ${kind} plugin updates`).click();
		assert.equal(f.requests.length, 0);
		assert.equal(f.plugin.settings.installed[kind].toUpdate, false);
	});
	await test(`${kind} public installer rejects ignored detached items without fetching or installing`, async () => {
		const f = await fixture();
		const item = { ...f.plugin.settings.installed[kind], toUpdate: true };
		f.plugin.settings.installed[kind].toUpdate = true;
		if (kind === 'official') await api.updatePlugin(f.modal, item, f.plugin.settings.commPlugins);
		else await api.updateUnofficialPlugin(f.modal, item, true);
		assert.equal(item.toUpdate, false);
		assert.equal(f.plugin.settings.installed[kind].toUpdate, false);
		assert.equal(f.requests.length, 0);
		assert.equal(f.installs.length, 0);
	});
	await test(`${kind} stale batch callback rechecks exclusions and pending count`, async () => {
		const f = await fixture();
		f.plugin.settings.ignoredUpdates = [];
		f.plugin.settings.installed[kind].toUpdate = true;
		const apply = f.action(`Apply ${kind} plugin updates`);
		assert.ok(apply.title.endsWith('(1)'));
		f.ignore(kind);
		await apply.click();
		assert.equal(f.requests.length, 0);
		assert.equal(f.installs.length, 0);
		assert.equal(f.action(`Apply ${kind} plugin updates`).disabled, true);
		assert.equal(f.plugin.settings.installed[kind].toUpdate, false);
	});
	await test(`${kind} cancellation is transient and the next scan can mark updates again`, async () => {
		const f = await fixture();
		f.plugin.settings.ignoredUpdates = [];
		f.plugin.settings.installed[kind].toUpdate = true;
		await f.action(`Cancel pending ${kind} plugin updates`).click();
		assert.equal(f.plugin.settings.installed[kind].toUpdate, false);
		assert.deepEqual(f.plugin.settings.ignoredUpdates, []);
		await f.action(`Search for ${kind} plugin updates`).click();
		assert.equal(f.plugin.settings.installed[kind].toUpdate, true);
	});
	await test(`${kind} ignore during async fetch blocks installation and pending scan marks`, async () => {
		const f = await fixture();
		f.plugin.settings.ignoredUpdates = [];
		f.setOnRequest(() => f.ignore(kind));
		await f.action(`Search for ${kind} plugin updates`).click();
		assert.equal(f.plugin.settings.installed[kind].toUpdate, false);
		f.plugin.settings.ignoredUpdates = [];
		if (kind === 'official') await api.updatePlugin(f.modal, f.plugin.settings.installed[kind], f.plugin.settings.commPlugins);
		else await api.updateUnofficialPlugin(f.modal, f.plugin.settings.installed[kind], true);
		assert.ok(f.requests.length > 0);
		assert.equal(f.installs.length, 0);
	});
	await test(`${kind} queued installer reads exclusions only after acquiring the operation lock`, async () => {
		const f = await fixture();
		f.plugin.settings.ignoredUpdates = [];
		let release!: () => void;
		const held = api.withPluginOperation(kind, () => new Promise<void>((resolve) => { release = resolve; }));
		await Promise.resolve();
		const queued = kind === 'official'
			? api.updatePlugin(f.modal, f.plugin.settings.installed[kind], f.plugin.settings.commPlugins)
			: api.updateUnofficialPlugin(f.modal, f.plugin.settings.installed[kind], true);
		f.ignore(kind);
		release();
		await Promise.all([held, queued]);
		assert.equal(f.requests.length, 0);
		assert.equal(f.installs.length, 0);
	});
}

await test('context menu persists ignore, clears detached/current flags and disables update', async () => {
	const f = await fixture();
	f.plugin.settings.ignoredUpdates = [];
	const item = { ...f.plugin.settings.installed.official, toUpdate: true };
	f.plugin.settings.installed.official.toUpdate = true;
	await api.contextMenuQPS({}, f.modal, item);
	const ignore = state.menu.items.find((entry) => entry.title === 'Ignore updates');
	assert.ok(ignore);
	await ignore.click();
	await ignore.click();
	assert.equal(f.plugin.settings.ignoredUpdates.length, 1);
	assert.equal(item.toUpdate, false);
	assert.equal(f.plugin.settings.installed.official.toUpdate, false);
	assert.deepEqual(f.plugin.savedData.ignoredUpdates, [{ id: 'official', name: 'official' }]);
	await api.contextMenuQPS({}, f.modal, item);
	assert.equal(state.menu.items.find((entry) => entry.title === 'Updates ignored')?.checked, true);
	assert.equal(state.menu.items.find((entry) => entry.title === 'Updates ignored')?.disabled, true);
	assert.equal(state.menu.items.find((entry) => entry.title === 'Update plugin')?.disabled, true);
});

await test('mobile row dots route to ignore and persist through Obsidian saveData without Node APIs', async () => {
	const f = await fixture();
	assert.equal(f.app.isMobile, true);
	f.plugin.settings.ignoredUpdates = [];
	const host = globalThis as unknown as { window?: unknown };
	const previousWindow = host.window;
	let nodeCalls = 0;
	host.window = { require: () => { nodeCalls++; throw new Error('Node APIs unavailable on mobile'); } };
	try {
		const row = { getAttribute: (name: string) => name === 'data-plugin-id' ? 'official' : null };
		const dots = { classList: { contains: (name: string) => name === 'button-container' }, parentElement: row };
		await api.handleClick({ target: { closest: () => dots } }, f.modal);
		const ignore = state.menu.items.find((entry) => entry.title === 'Ignore updates');
		assert.ok(ignore, 'mobile row dots must expose the real ignore action');
		await ignore.click();
		assert.deepEqual(f.plugin.savedData.ignoredUpdates, [{ id: 'official', name: 'official' }]);
		await f.plugin.loadSettings();
		assert.deepEqual(f.plugin.settings.ignoredUpdates, [{ id: 'official', name: 'official' }]);
		assert.equal(nodeCalls, 0);
	} finally {
		if (previousWindow === undefined) delete host.window;
		else host.window = previousWindow;
	}
});

await test('settings sort uninstalled saved names and removal persists, allowing both installers again', async () => {
	const f = await fixture();
	const tab = new api.QPSSettingTab(f.app, f.plugin);
	let refreshed = false;
	tab.display = () => { refreshed = true; };
	tab.addIgnoredUpdatesList();
	const rows = state.settings.filter((entry) => typeof entry.remove === 'function');
	assert.deepEqual(rows.map((entry) => entry.name), ['Alpha uninstalled', 'official', 'unofficial']);
	for (const row of rows) await row.remove();
	assert.equal(refreshed, true);
	assert.deepEqual(f.plugin.savedData.ignoredUpdates, []);
	await f.plugin.loadSettings();
	await api.updatePlugin(f.modal, f.plugin.settings.installed.official, f.plugin.settings.commPlugins);
	await api.updateUnofficialPlugin(f.modal, f.plugin.settings.installed.unofficial, true);
	assert.deepEqual(f.installs, ['official', 'unofficial']);
});

async function zipFixture(id: string) {
	const enabled = new Set([id]);
	const folder = `plugins/${id}`;
	const files = new Map<string, Uint8Array>([
		[`${folder}/main.js`, strToU8('original main')],
		[`${folder}/manifest.json`, strToU8(JSON.stringify(manifest(id))) ]
	]);
	const directories = new Set(['plugins', folder]);
	const calls = { writes: 0, disable: 0, disableAndSave: 0, enable: 0, enableAndSave: 0, reopened: 0 };
	const snapshot = () => Array.from(files, ([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]);
	const originalFiles = snapshot();
	let resumeDisable!: () => void;
	let reachedDisable!: () => void;
	const paused = new Promise<void>((resolve) => { resumeDisable = resolve; });
	const disabled = new Promise<void>((resolve) => { reachedDisable = resolve; });
	const disable = async (): Promise<void> => {
		enabled.delete(id);
		reachedDisable();
		await paused;
	};
	// This host models plugin loading and byte-level vault IO, including real ZIP extraction.
	let plugin: InstanceType<typeof api.QuickPluginSwitcher>;
	const app = {
		isMobile: true,
		vault: { adapter: {
			exists: async (name: string) => files.has(name) || directories.has(name),
			getFullPath: (name: string) => name,
			mkdir: async (name: string) => { directories.add(name); },
			readBinary: async (name: string) => {
				assert.ok(files.has(name), `Missing fixture file ${name}`);
				return files.get(name)!.slice().buffer;
			},
			writeBinary: async (name: string, data: ArrayBuffer) => { calls.writes++; files.set(name, new Uint8Array(data)); },
			write: async (name: string, data: string) => { calls.writes++; files.set(name, strToU8(data)); }
		} },
		plugins: {
			manifests: { [id]: manifest(id) },
			getPlugin: (pluginId: string): unknown => enabled.has(pluginId) ? plugin : null,
			getPluginFolder: () => 'plugins',
			disablePlugin: async () => { calls.disable++; await disable(); },
			disablePluginAndSave: async () => { calls.disableAndSave++; await disable(); },
			enablePlugin: async () => { calls.enable++; enabled.add(id); },
			enablePluginAndSave: async () => { calls.enableAndSave++; enabled.add(id); },
			loadManifests: async () => {
				app.plugins.manifests[id] = JSON.parse(new TextDecoder().decode(files.get(`${folder}/manifest.json`)));
			},
			installPlugin: async () => { assert.fail('ZIP mode must use the archive installer'); }
		}
	};
	plugin = new api.QuickPluginSwitcher(app, { id: 'quick-plugin-switcher', version: '1.0.0' });
	await plugin.loadSettings();
	await plugin.installedUpdate();
	plugin.settings.unofficialPluginRepos[id] = `fixture/${id}`;
	plugin.settings.unofficialPluginZipMode[id] = true;
	plugin.settings.installed[id].toUpdate = true;
	const item = { ...plugin.settings.installed[id] };
	const modal = {
		app, plugin, modalKind: 'installed', containerEl: { isConnected: true },
		close: () => { modal.containerEl.isConnected = false; },
		onOpen: async () => { calls.reopened++; }
	};
	plugin.openQuickPluginSwitcherModal = async () => { calls.reopened++; };
	const releaseManifest = manifest(id, '2.0.0');
	const archive = zipSync({ 'manifest.json': strToU8(JSON.stringify(releaseManifest)), 'main.js': strToU8('updated main') });
	state.request = async (url: string) => {
		const json = url.includes('/releases/latest')
			? { tag_name: '2.0.0', draft: false, prerelease: false, assets: [{ name: `${id}.zip`, browser_download_url: `https://github.com/fixture/${id}/releases/download/2.0.0/${id}.zip`, size: archive.length }] }
			: releaseManifest;
		return { status: 200, json, headers: {}, text: JSON.stringify(json), arrayBuffer: archive.slice().buffer };
	};
	return { app, plugin, modal, item, enabled, calls, files, folder, disabled, resumeDisable, snapshot, originalFiles };
}

for (const id of ['unofficial']) {
	await test(`${id} ZIP: ignore while disable is paused cancels all writes and restores enabled state`, async () => {
		const f = await zipFixture(id);
		const update = api.updateUnofficialPlugin(f.modal, f.item, true);
		await Promise.race([f.disabled, update.then(() => { assert.fail('Update finished before reaching disable'); })]);
		assert.equal(f.enabled.has(id), false);
		assert.equal(f.calls.writes, 0);
		f.plugin.settings.ignoredUpdates.push({ id, name: id });
		f.resumeDisable();
		await update;
		assert.equal(f.calls.writes, 0, 'Ignoring during disable must prevent ZIP extraction');
		assert.deepEqual(f.snapshot(), f.originalFiles);
		assert.equal(f.app.plugins.manifests[id].version, '1.0.0');
		assert.equal(f.item.version, '1.0.0');
		assert.equal(f.item.toUpdate, false);
		assert.equal(f.plugin.settings.installed[id].toUpdate, false);
		assert.equal(f.enabled.has(id), true);
		assert.equal(f.calls.reopened, 1);
		assert.equal(f.calls.disableAndSave, 1);
		assert.equal(f.calls.enableAndSave, 1);
	});
	await test(`${id} ZIP: normal update still extracts the release and restores enabled state`, async () => {
		const f = await zipFixture(id);
		const update = api.updateUnofficialPlugin(f.modal, f.item, true);
		await Promise.race([f.disabled, update.then(() => { assert.fail('Update finished before reaching disable'); })]);
		f.resumeDisable();
		await update;
		assert.ok(f.calls.writes > 0);
		assert.equal(new TextDecoder().decode(f.files.get(`${f.folder}/main.js`)), 'updated main');
		assert.equal(f.app.plugins.manifests[id].version, '2.0.0');
		assert.equal(f.enabled.has(id), true);
		assert.equal(f.item.toUpdate, false);
		assert.equal(f.plugin.settings.installed[id].toUpdate, false);
		assert.equal(f.calls.reopened, 1);
		assert.equal(f.calls.disableAndSave, 1);
	});
}

// QPS never updates itself, in either scan, either direct installer, or ZIP mode.
const selfInstalled = () => ({
	...manifest('quick-plugin-switcher', '1.0.0'),
	enabled: true,
	groupInfo: { hidden: false, groupIndices: [], groupWasEnabled: false },
	delayed: false,
	time: 0,
	toUpdate: true
});
await test('self is excluded from both scans, both pending counts and the add banner', async () => {
	const f = await fixture();
	const selfId = 'quick-plugin-switcher';
	// The fixture's default ignore list would hide the other plugins from both scans.
	f.plugin.settings.ignoredUpdates = [];
	f.plugin.settings.installed[selfId] = selfInstalled();
	// Stage 1: make the self entry a real official plugin with a resolvable repo, so the
	// official scan would request it if the self exclusion were missing.
	f.plugin.settings.plugins = ['official', selfId];
	f.plugin.settings.commPlugins[selfId] = {
		...manifest(selfId),
		repo: 'fixture/self-official',
		groupCommInfo: { hidden: false, groupIndices: [] },
		downloads: 0,
		updated: 0,
		hasNote: false
	};
	assert.equal(f.plugin.settings.unofficialPluginRepos[selfId], undefined);
	assert.equal(
		api.isUnofficialPlugin(f.app, f.plugin.settings.installed[selfId], f.plugin.settings),
		false,
		'the self entry must be classified as official for this stage to be meaningful'
	);
	await f.action('Search for official plugin updates').click();
	assert.ok(
		f.requests.some((url) => url.includes('fixture/official')),
		'the official scan must still check other official plugins'
	);
	assert.equal(
		f.requests.some((url) => url.includes('self-official')),
		false,
		'the official scan must not request the self entry'
	);
	assert.equal(f.plugin.settings.installed[selfId].toUpdate, false);

	// Stage 2: reclassify it as unofficial (dropped from the catalog, different repo) and
	// check the unofficial scan instead.
	f.plugin.settings.plugins = ['official'];
	f.plugin.settings.unofficialPluginRepos[selfId] = 'fixture/self-unofficial';
	assert.equal(
		api.isUnofficialPlugin(f.app, f.plugin.settings.installed[selfId], f.plugin.settings),
		true,
		'the self entry must be classified as unofficial for this stage to be meaningful'
	);
	await f.action('Search for unofficial plugin updates').click();
	assert.ok(
		f.requests.some((url) => url.includes('fixture/unofficial')),
		'the unofficial scan must still check other unofficial plugins'
	);
	assert.equal(
		f.requests.some(
			(url) => url.includes('self-unofficial') || url.includes('self-official')
		),
		false,
		'the unofficial scan must not request the self entry'
	);
	assert.equal(f.plugin.settings.installed[selfId].toUpdate, false);

	for (const kind of ['official', 'unofficial']) {
		f.plugin.settings.installed[selfId].toUpdate = true;
		// Only the one other plugin found by that scan may count; the self flag is cleared.
		const apply = f.action(`Apply ${kind} plugin updates`);
		assert.ok(apply.title.endsWith('(1)'), `${kind} pending count must exclude the self entry`);
		assert.equal(f.plugin.settings.installed[selfId].toUpdate, false);
	}
});

await test('self never offers a GitHub repository update source in the context menu', async () => {
	const f = await fixture();
	const selfId = 'quick-plugin-switcher';
	f.plugin.settings.ignoredUpdates = [];
	// The self entry is explicitly unofficial and not a dev plugin, so the only reason it must
	// lose the entry is the self guard itself.
	f.plugin.settings.plugins = ['official'];
	f.plugin.settings.installed[selfId] = selfInstalled();
	f.plugin.settings.installed[selfId].dir = '';
	f.plugin.settings.unofficialPluginRepos[selfId] = 'fixture/self-unofficial';
	assert.equal(
		api.isUnofficialPlugin(f.app, f.plugin.settings.installed[selfId], f.plugin.settings),
		true,
		'the self entry must be classified as unofficial for this check to be meaningful'
	);
	await api.contextMenuQPS({}, f.modal, f.plugin.settings.installed[selfId]);
	assert.equal(
		state.menu.items.some(
			(entry) =>
				entry.title === 'Set GitHub repository' || entry.title === 'Edit GitHub repository'
		),
		false,
		'the self entry must not offer an update-source configuration entry'
	);
	assert.equal(
		state.menu.items.some((entry) => entry.title === 'Update plugin' && entry.disabled !== true),
		false,
		'the self entry must not offer a working update action'
	);

	// Another unofficial plugin keeps the entry.
	f.plugin.settings.unofficialPluginRepos.unofficial = 'fixture/unofficial';
	const otherItem = f.plugin.settings.installed.unofficial;
	assert.equal(
		api.isUnofficialPlugin(f.app, otherItem, f.plugin.settings),
		true,
		'the other plugin must be unofficial as well'
	);
	await api.contextMenuQPS({}, f.modal, otherItem);
	assert.equal(
		state.menu.items.some((entry) => entry.title === 'Edit GitHub repository'),
		true,
		'the update-source entry must stay available for other plugins'
	);
});

await test('self update requests are rejected before the lock, with stale flags cleared', async () => {
	const f = await fixture();
	f.plugin.settings.ignoredUpdates = [];
	const selfItem = { ...manifest('quick-plugin-switcher', '1.0.0'), toUpdate: true };
	f.plugin.settings.installed['quick-plugin-switcher'] = { ...selfItem };
	f.plugin.settings.unofficialPluginRepos['quick-plugin-switcher'] = 'fixture/self';
	// ZIP mode must not open a second path into a self install.
	f.plugin.settings.unofficialPluginZipMode['quick-plugin-switcher'] = true;
	await api.updatePlugin(f.modal, selfItem, f.plugin.settings.commPlugins);
	await api.updateUnofficialPlugin(f.modal, selfItem, true);
	assert.equal(selfItem.toUpdate, false);
	assert.equal(f.plugin.settings.installed['quick-plugin-switcher'].toUpdate, false);
	assert.equal(f.requests.length, 0);
	assert.equal(f.installs.length, 0);
});

await test('self update is rejected inside the operation lock when the running id changes', async () => {
	const f = await fixture();
	f.plugin.settings.ignoredUpdates = [];
	// The item is queued under an alias that does not look like QPS yet, so both public
	// entry points really enter the operation queue instead of returning pre-lock.
	const alias = 'renamed-qps';
	const aliasItem = { ...manifest(alias, '1.0.0'), toUpdate: true };
	f.plugin.settings.installed[alias] = { ...aliasItem };
	f.plugin.settings.unofficialPluginRepos[alias] = 'fixture/renamed-qps';
	let release!: () => void;
	const held = api.withPluginOperation(alias, () => new Promise<void>((resolve) => { release = resolve; }));
	await Promise.resolve();
	const queuedOfficial = api.updatePlugin(f.modal, aliasItem, f.plugin.settings.commPlugins);
	const queuedUnofficial = api.updateUnofficialPlugin(f.modal, aliasItem, true);
	let settled = 0;
	void queuedOfficial.then(() => settled++);
	void queuedUnofficial.then(() => settled++);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(settled, 0, 'both calls must still be waiting on the held operation lock');
	// Only once the running instance reports the alias must the in-lock recheck reject it.
	f.plugin.manifest.id = alias;
	release();
	await Promise.all([held, queuedOfficial, queuedUnofficial]);
	assert.equal(f.requests.length, 0);
	assert.equal(f.installs.length, 0);
	assert.equal(aliasItem.toUpdate, false);
	assert.equal(f.plugin.settings.installed[alias].toUpdate, false);
});

await test('self context menu disables update and suppresses a stale pending update entry', async () => {
	const f = await fixture();
	f.plugin.settings.ignoredUpdates = [];
	const selfItem = selfInstalled();
	f.plugin.settings.installed['quick-plugin-switcher'] = { ...selfItem };
	await api.contextMenuQPS({}, f.modal, selfItem);
	assert.equal(state.menu.items.find((entry) => entry.title === 'Update plugin')?.disabled, true);
	assert.equal(state.menu.items.some((entry) => entry.title === 'Cancel pending update'), false);
	// The official row keeps its update affordance.
	const otherItem = { ...f.plugin.settings.installed.official, toUpdate: true };
	await api.contextMenuQPS({}, f.modal, otherItem);
	assert.equal(state.menu.items.find((entry) => entry.title === 'Update plugin')?.disabled, false);
});

console.log(`Ignored updates verification passed: ${passed} tests.`);
