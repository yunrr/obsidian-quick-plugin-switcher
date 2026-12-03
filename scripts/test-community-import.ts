import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Exercise both real consumers and the real refresh coalescer; replace only host I/O
// and the final installation boundary. Generated bundles stay inside the workspace.
fs.mkdirSync(path.resolve('_tmp'), { recursive: true });
const outputDir = fs.mkdtempSync(path.resolve('_tmp/community-import-'));
const outfile = path.join(outputDir, 'harness.cjs');
interface Installation { ids: string[]; enable: boolean }
const state = { desktop: true, notices: [] as string[], installs: [] as Installation[] };
(globalThis as unknown as { __communityImport: typeof state }).__communityImport = state;
const mockObsidian = `
export const Platform = { get isDesktop() { return globalThis.__communityImport.desktop; }, isMobile: false, isMacOS: false };
export const normalizePath = p => p.replaceAll('\\\\', '/');
export class Notice { constructor(message) { globalThis.__communityImport.notices.push(message); } }
export class Plugin { constructor(app, manifest) { this.app = app; this.manifest = manifest; } }
export class PluginSettingTab {}
export class Modal {}
export class FileSystemAdapter { constructor(base) { this.base = base; } getBasePath() { return this.base; } }
export class SuggestModal {}
export class AbstractInputSuggest {}
export class Component {}
export class Scope {}
export class ButtonComponent {}
export class TextComponent {}
export class DropdownComponent {}
export class ToggleComponent {}
export class Setting {}
export class Menu {}
export class TFolder {}
export const MarkdownRenderer = {};
export function setIcon() {}
export function setTooltip() {}
export const debounce = fn => fn;
export const prepareSimpleSearch = () => () => null;
export const prepareFuzzySearch = () => () => null;
export const requestUrl = () => { throw new Error('Unexpected host network request'); };
`;
await build({
	stdin: {
		contents: `export { default as QuickPluginSwitcher } from './src/main.ts';
export { FileSystemAdapter } from 'obsidian';
export { installFromList, installPluginFromOtherVault } from './src/community_sync.ts';`,
		resolveDir: process.cwd()
	},
	outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
	plugins: [{
		name: 'community-import-host',
		setup(builder) {
			builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'host' }));
			builder.onLoad({ filter: /.*/, namespace: 'host' }, () => ({ contents: mockObsidian, loader: 'js' }));
			builder.onResolve({ filter: /^\.\/groups\.ts$/ }, (args) =>
				args.importer.endsWith('community_sync.ts') ? { path: 'install', namespace: 'host-install' } : undefined
			);
			builder.onLoad({ filter: /.*/, namespace: 'host-install' }, () => ({
				contents: `export async function installAllPluginsInGroup(modal, ids, enable) {
  globalThis.__communityImport.installs.push({ ids: [...ids], enable });
}`, loader: 'js'
			}));
		}
	}]
});
const api = await import(pathToFileURL(outfile).href);
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: Error) => void } {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}
type ImportKind = 'list' | 'vault';
function fixture(kind: ImportKind) {
	state.desktop = true;
	state.notices = [];
	state.installs = [];
	let selected = true;
	let valid = true;
	let cacheLoads = 0;
	let refreshes = 0;
	let saves = 0;
	let cacheTask = async (): Promise<void> => {};
	let networkTask = async (): Promise<boolean> => false;
	const listFile = path.join('fixture', 'plugins.json');
	const vaultDir = path.join('fixture', 'other-vault');
	const pluginsDir = path.join(vaultDir, '.obsidian', 'plugins');
	const mockFs = {
		realpathSync: (file: string): string => path.resolve(file),
		statSync: (file: string) => ({ isDirectory: () => valid && file === pluginsDir }),
		existsSync(file: string): boolean {
			return valid && [path.join(vaultDir, '.obsidian'), pluginsDir,
				...['official', 'unknown'].flatMap(id => ['manifest.json', 'main.js'].map(name => path.join(pluginsDir, id, name)))].includes(file);
		},
		readdirSync: () => ['official', 'unknown'],
		readFileSync(file: string): string {
			if (file === listFile) return valid ? '["official","unknown"]' : '{}';
			return JSON.stringify({ id: path.basename(path.dirname(file)) });
		}
	};
	(globalThis as unknown as { window: unknown }).window = {
		electron: { remote: { dialog: { showOpenDialogSync: (options: { properties: string[]; defaultPath?: string }) => selected ? [options.properties.includes('openDirectory') ? options.defaultPath ?? vaultDir : listFile] : undefined } } },
		require(name: string) {
			if (name === 'fs') return mockFs;
			if (name === 'path') return path;
			throw new Error(`Unexpected module ${name}`);
		}
	};
	const app = { vault: { getName: () => 'current-vault', configDir: '.obsidian', adapter: new api.FileSystemAdapter(path.join('fixture', 'current-vault')) } };
	const plugin = new api.QuickPluginSwitcher(app, { id: 'quick-plugin-switcher' });
	plugin.settings = { plugins: [], commPlugins: {}, lastFetchExe: 0 };
	plugin.ensureCatalog = async () => { cacheLoads++; await cacheTask(); };
	plugin.pluginsCommInfo = async () => { refreshes++; return await networkTask(); };
	plugin.saveSettings = async () => { saves++; };
	const modal = { app, plugin };
	const loadCatalog = (): void => {
		// Replacing settings catches consumers that captured the original empty object.
		plugin.settings = { ...plugin.settings, plugins: ['official'], commPlugins: { official: { id: 'official' } } };
	};
	return {
		plugin, modal, loadCatalog,
		run: (enable = false): Promise<void> => kind === 'list' ? api.installFromList(modal, enable) : api.installPluginFromOtherVault(modal, enable),
		setCache: (task: () => Promise<void>) => { cacheTask = task; },
		setNetwork: (task: () => Promise<boolean>) => { networkTask = task; },
		cancel: () => { selected = false; },
		invalidate: () => { valid = false; },
		unload: () => { plugin.unloading = true; },
		counts: () => ({ cacheLoads, refreshes, saves })
	};
}
let passed = 0;
async function test(name: string, run: () => Promise<void>): Promise<void> {
	await run();
	passed++;
	console.log(`PASS ${name}`);
}
function assertConnectionNotice(): void {
	assert.ok(state.notices.some(message => /catalog/i.test(message) && /connect/i.test(message) && /try again/i.test(message)), JSON.stringify(state.notices));
	assert.ok(state.notices.every(message => !message.includes('private transport detail')));
}
for (const kind of ['list', 'vault'] as const) {
	await test(`${kind}: cold import waits for network, uses live catalog and preserves enable`, async () => {
		const f = fixture(kind);
		const gate = deferred<boolean>();
		f.setNetwork(async () => { const success = await gate.promise; if (success) f.loadCatalog(); return success; });
		const pending = f.run(true);
		await tick();
		assert.deepEqual(state.installs, [], 'must not install an empty list while the catalog request is pending');
		assert.equal(f.counts().refreshes, 1);
		gate.resolve(true);
		await pending;
		assert.deepEqual(state.installs, [{ ids: ['official'], enable: true }]);
		assert.equal(f.counts().saves, 1);
	});
	await test(`${kind}: warm cache avoids network and preserves enable false`, async () => {
		const f = fixture(kind);
		f.setCache(async () => { f.loadCatalog(); });
		await f.run(false);
		assert.deepEqual(state.installs, [{ ids: ['official'], enable: false }]);
		assert.deepEqual(f.counts(), { cacheLoads: 1, refreshes: 0, saves: 0 });
	});
	await test(`${kind}: failed refresh shows a retry notice and the next import succeeds`, async () => {
		const f = fixture(kind);
		await f.run();
		assert.deepEqual(state.installs, []);
		assertConnectionNotice();
		assert.equal(f.plugin.settings.lastFetchExe, 0);
		f.setNetwork(async () => { f.loadCatalog(); return true; });
		await f.run();
		assert.deepEqual(state.installs, [{ ids: ['official'], enable: false }]);
		assert.equal(f.counts().refreshes, 2);
	});
	await test(`${kind}: rejected refresh stays private and can be retried`, async () => {
		const f = fixture(kind);
		f.setNetwork(async () => { throw new Error('private transport detail'); });
		await f.run();
		assert.deepEqual(state.installs, []);
		assertConnectionNotice();
		assert.equal(f.plugin.settings.lastFetchExe, 0);
		f.setNetwork(async () => { f.loadCatalog(); return true; });
		await f.run(true);
		assert.deepEqual(state.installs, [{ ids: ['official'], enable: true }]);
	});
	await test(`${kind}: a success result without a usable catalog cannot start installation`, async () => {
		const f = fixture(kind);
		f.setNetwork(async () => true);
		await f.run();
		assert.deepEqual(state.installs, []);
		assertConnectionNotice();
	});
	await test(`${kind}: rejected cache load reports failure and a later import recovers`, async () => {
		const f = fixture(kind);
		f.setCache(async () => { throw new Error('private transport detail'); });
		await f.run();
		assert.deepEqual(state.installs, []);
		assert.equal(f.counts().refreshes, 0);
		assertConnectionNotice();
		f.setCache(async () => { f.loadCatalog(); });
		await f.run();
		assert.deepEqual(state.installs, [{ ids: ['official'], enable: false }]);
	});
	await test(`${kind}: cancellation does not load or refresh the catalog`, async () => {
		const f = fixture(kind);
		f.cancel();
		await f.run();
		assert.deepEqual(f.counts(), { cacheLoads: 0, refreshes: 0, saves: 0 });
		assert.deepEqual(state.installs, []);
	});
	await test(`${kind}: invalid input does not load or refresh the catalog`, async () => {
		const f = fixture(kind);
		f.invalidate();
		await f.run();
		assert.deepEqual(f.counts(), { cacheLoads: 0, refreshes: 0, saves: 0 });
		assert.deepEqual(state.installs, []);
	});
	await test(`${kind}: unsupported platform does not load or refresh the catalog`, async () => {
		const f = fixture(kind);
		state.desktop = false;
		await f.run();
		assert.deepEqual(f.counts(), { cacheLoads: 0, refreshes: 0, saves: 0 });
		assert.deepEqual(state.installs, []);
	});
	await test(`${kind}: unloading while cache is pending prevents refresh and installation`, async () => {
		const f = fixture(kind);
		const gate = deferred<void>();
		f.setCache(async () => { await gate.promise; f.loadCatalog(); });
		const pending = f.run();
		await tick();
		f.unload();
		gate.resolve();
		await pending;
		assert.deepEqual(state.installs, []);
		assert.equal(f.counts().refreshes, 0);
	});
	await test(`${kind}: unloading while refresh is pending prevents installation`, async () => {
		const f = fixture(kind);
		const gate = deferred<boolean>();
		f.setNetwork(async () => { await gate.promise; f.loadCatalog(); return true; });
		const pending = f.run();
		await tick();
		assert.equal(f.counts().refreshes, 1);
		f.unload();
		gate.resolve(true);
		await pending;
		assert.deepEqual(state.installs, []);
	});
}
await test('both import consumers share an existing in-flight refresh through real exeAfterDelay', async () => {
	const f = fixture('list');
	const gate = deferred<boolean>();
	f.setNetwork(async () => { await gate.promise; f.loadCatalog(); return true; });
	const background = f.plugin.exeAfterDelay(f.plugin.pluginsCommInfo.bind(f.plugin));
	const listImport = api.installFromList(f.modal, true);
	const vaultImport = api.installPluginFromOtherVault(f.modal, false);
	await tick();
	assert.equal(f.counts().refreshes, 1);
	assert.equal(state.installs.length, 0);
	gate.resolve(true);
	await Promise.all([background, listImport, vaultImport]);
	assert.deepEqual([...state.installs].sort((a, b) => Number(a.enable) - Number(b.enable)),
		[{ ids: ['official'], enable: false }, { ids: ['official'], enable: true }]);
	assert.equal(f.counts().saves, 1);
});
console.log(`${passed} community import regression tests passed.`);
