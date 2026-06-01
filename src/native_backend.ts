import { Notice, Platform, requestUrl } from 'obsidian';
import path from 'path';
import type QuickPluginSwitcher from './main.ts';

type NativeCommand =
	| 'check-plugin-updates'
	| 'install-plugins'
	| 'update-plugins'
	| 'check-theme-updates'
	| 'install-themes'
	| 'update-themes';

type NativeOperation = 'install' | 'update';

interface NativeCommandPayload {
	obsidianDir: string;
	pluginsDir: string;
	themesDir: string;
	ids?: string[];
	themes?: string[];
	selfPluginId?: string;
	maxConcurrency?: number;
	githubToken?: string;
	pluginRegistry?: PluginCommInfo[];
	themeRegistry?: NativeThemeRegistryEntry[];
}

interface NativeThemeRegistryEntry {
	name: string;
	author: string;
	repo: string;
	screenshot?: string;
	modes?: string[];
	legacy?: boolean;
}

interface NativeInstallEntry {
	id?: string;
	name: string;
	repo: string;
	version?: string;
}

export interface NativeInstallResponse {
	ok: boolean;
	installed: NativeInstallEntry[];
	updated: NativeInstallEntry[];
	skipped: NativeInstallEntry[];
	errors: string[];
}

export interface NativePluginUpdate {
	id: string;
	name: string;
	repo: string;
	currentVersion: string;
	latestVersion: string;
}

export interface NativeThemeUpdate {
	name: string;
	repo: string;
	currentVersion: string;
	latestVersion: string;
}

export interface NativeCheckPluginUpdatesResponse {
	ok: boolean;
	checked: number;
	skippedDev: number;
	updates: NativePluginUpdate[];
	errors: string[];
}

export interface NativeCheckThemeUpdatesResponse {
	ok: boolean;
	checked: number;
	updates: NativeThemeUpdate[];
	errors: string[];
}

interface NativeProgressEvent {
	event: 'start' | 'success' | 'skipped' | 'error';
	operation: NativeOperation | 'check';
	kind: 'plugin' | 'theme';
	name: string;
	id?: string;
	repo: string;
	version?: string;
	current?: number;
	total: number;
	error?: string;
}

interface NodeFs {
	existsSync(path: string): boolean;
}

interface NodeChildProcess {
	spawn(
		command: string,
		args: string[],
		options: {
			windowsHide: boolean;
			stdio: ['pipe', 'pipe', 'pipe'];
		}
	): NativeChildProcess;
}

interface NativeReadable {
	on(event: 'data', listener: (chunk: Buffer) => void): void;
}

interface NativeWritable {
	write(chunk: string): void;
	end(): void;
}

interface NativeChildProcess {
	stdin: NativeWritable;
	stdout: NativeReadable;
	stderr: NativeReadable;
	on(event: 'error', listener: (error: Error) => void): void;
	on(event: 'close', listener: (code: number | null) => void): void;
}

interface NodeRequire {
	(id: 'fs'): NodeFs;
	(id: 'child_process'): NodeChildProcess;
	(id: string): unknown;
}

interface WindowWithRequire extends Window {
	require?: NodeRequire;
}

interface VaultWithConfigDir {
	configDir?: string;
}

interface PluginManagerWithLoadManifests {
	loadManifests?: () => Promise<void>;
}

interface CustomCssWithLoadThemes {
	loadThemes?: () => Promise<void>;
}

const DEFAULT_NATIVE_BATCH_CONCURRENCY = 6;
const MIN_NATIVE_BATCH_CONCURRENCY = 1;
const MAX_NATIVE_BATCH_CONCURRENCY = 16;
const COMMUNITY_THEMES_URL =
	'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-css-themes.json';

let cachedThemeRegistry: NativeThemeRegistryEntry[] | null = null;

function getNodeRequire(): NodeRequire | null {
	return (window as WindowWithRequire).require ?? null;
}

function getConfigDir(plugin: QuickPluginSwitcher): string {
	return (plugin.app.vault as unknown as VaultWithConfigDir).configDir ?? '.obsidian';
}

function getObsidianDir(plugin: QuickPluginSwitcher): string {
	return plugin.app.vault.adapter.getFullPath(getConfigDir(plugin));
}

function getPluginsDir(plugin: QuickPluginSwitcher): string {
	return plugin.app.vault.adapter.getFullPath(`${getConfigDir(plugin)}/plugins`);
}

function getThemesDir(plugin: QuickPluginSwitcher): string {
	return plugin.app.vault.adapter.getFullPath(`${getConfigDir(plugin)}/themes`);
}

function getPluginDir(plugin: QuickPluginSwitcher): string {
	return plugin.app.vault.adapter.getFullPath(
		`${getConfigDir(plugin)}/plugins/${plugin.manifest.id}`
	);
}

function basePathPayload(plugin: QuickPluginSwitcher): Pick<
	NativeCommandPayload,
	'obsidianDir' | 'pluginsDir' | 'themesDir' | 'githubToken'
> {
	return {
		obsidianDir: getObsidianDir(plugin),
		pluginsDir: getPluginsDir(plugin),
		themesDir: getThemesDir(plugin),
		githubToken: plugin.settings.githubToken?.trim() || undefined
	};
}

function nativeBatchConcurrency(plugin: QuickPluginSwitcher): number {
	const value = plugin.settings.nativeBatchConcurrency;
	if (!Number.isFinite(value)) return DEFAULT_NATIVE_BATCH_CONCURRENCY;
	return Math.min(
		Math.max(Math.trunc(value), MIN_NATIVE_BATCH_CONCURRENCY),
		MAX_NATIVE_BATCH_CONCURRENCY
	);
}

function getBackendExecutable(plugin: QuickPluginSwitcher): string | null {
	const nodeRequire = getNodeRequire();
	if (!nodeRequire) return null;

	const fs = nodeRequire('fs') as NodeFs;
	const exeName = process.platform === 'win32' ? 'qps-backend.exe' : 'qps-backend';
	const pluginDir = getPluginDir(plugin);
	const candidates = [
		path.join(pluginDir, 'backend', exeName),
		path.join(pluginDir, exeName),
		path.join(pluginDir, 'native', 'qps-backend', 'target', 'release', exeName),
		path.join(process.cwd?.() ?? '', 'backend', exeName),
		path.join(process.cwd?.() ?? '', 'native', 'qps-backend', 'target', 'release', exeName)
	];

	return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function pluginRegistryPayload(plugin: QuickPluginSwitcher): PluginCommInfo[] {
	return Object.values(plugin.settings.commPlugins ?? {});
}

async function ensurePluginRegistry(plugin: QuickPluginSwitcher): Promise<boolean> {
	if (pluginRegistryPayload(plugin).length) return true;

	new Notice('Refreshing cached community plugin list...', 2500);
	const success = await plugin.pluginsCommInfo();
	if (!success) {
		new Notice('Failed to refresh community plugin list. Check network, then retry.', 6000);
	}
	return success;
}

async function themeRegistryPayload(): Promise<NativeThemeRegistryEntry[] | undefined> {
	if (cachedThemeRegistry?.length) return cachedThemeRegistry;

	try {
		const response = await requestUrl(COMMUNITY_THEMES_URL);
		if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
		cachedThemeRegistry = response.json as NativeThemeRegistryEntry[];
		return cachedThemeRegistry;
	} catch (error) {
		console.warn('Failed to fetch community theme registry.', error);
		new Notice('Failed to load marketplace theme list', 5000);
		return undefined;
	}
}

function parseProgressLine(line: string): NativeProgressEvent | null {
	const prefix = 'QPS_PROGRESS ';
	if (!line.startsWith(prefix)) return null;
	try {
		return JSON.parse(line.slice(prefix.length)) as NativeProgressEvent;
	} catch {
		return null;
	}
}

function progressPrefix(event: NativeProgressEvent): string {
	return event.current ? `${event.current}/${event.total} ` : '';
}

function versionSuffix(event: NativeProgressEvent): string {
	return event.version ? ` version ${event.version}` : '';
}

function nativeSubject(event: NativeProgressEvent): string {
	return `${event.kind} ${event.name}`;
}

function showProgressNotice(event: NativeProgressEvent): void {
	const prefix = progressPrefix(event);
	const subject = nativeSubject(event);
	if (event.event === 'start') {
		const verb =
			event.operation === 'check'
				? 'Checking'
				: event.operation === 'install'
					? 'Installing'
					: 'Updating';
		new Notice(`${prefix}${verb} ${subject}`, 2500);
		return;
	}
	if (event.event === 'success') {
		if (event.operation === 'check') {
			new Notice(`${prefix}Update found for ${subject}${versionSuffix(event)}`, 3500);
			return;
		}
		const verb = event.operation === 'install' ? 'installed' : 'updated';
		new Notice(`${prefix}${event.name} ${verb}${versionSuffix(event)}`, 3000);
		return;
	}
	if (event.event === 'skipped') {
		const reason = event.error ? `: ${event.error}` : '';
		new Notice(`${prefix}Skipped ${subject}${versionSuffix(event)}${reason}`, 3000);
		return;
	}
	if (event.event === 'error') {
		const reason = event.error ? `: ${event.error}` : '';
		new Notice(`${prefix}Failed to ${event.operation} ${subject}${reason}`, 6000);
	}
}

async function runNativeBackend<T>(
	plugin: QuickPluginSwitcher,
	command: NativeCommand,
	payload: NativeCommandPayload
): Promise<T | null> {
	if (!Platform.isDesktop) {
		new Notice('Native install/update is only available on desktop', 3000);
		return null;
	}

	const nodeRequire = getNodeRequire();
	if (!nodeRequire) {
		new Notice('Node.js bridge is unavailable in this Obsidian runtime', 3500);
		return null;
	}

	const executable = getBackendExecutable(plugin);
	if (!executable) {
		new Notice('Native backend not found. Run npm run build:backend and rebuild the plugin.', 7000);
		return null;
	}

	const childProcess = nodeRequire('child_process') as NodeChildProcess;
	return await new Promise<T | null>((resolve) => {
		const child = childProcess.spawn(executable, [command], {
			windowsHide: true,
			stdio: ['pipe', 'pipe', 'pipe']
		});
		let stdout = '';
		let stderr = '';
		let stderrRemainder = '';
		let settled = false;

		const settle = (value: T | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk) => {
			const text = chunk.toString('utf8');
			stderr += text;
			const lines = `${stderrRemainder}${text}`.split(/\r?\n/);
			stderrRemainder = lines.pop() ?? '';
			for (const line of lines) {
				const event = parseProgressLine(line);
				if (event) showProgressNotice(event);
			}
		});
		child.on('error', (error) => {
			new Notice(`Native backend failed: ${error.message}`, 7000);
			settle(null);
		});
		child.on('close', (code) => {
			if (stderrRemainder) {
				const event = parseProgressLine(stderrRemainder);
				if (event) showProgressNotice(event);
			}
			if (code !== 0) {
				const message = stderr.trim() || `exit code ${code}`;
				new Notice(`Native backend failed: ${message}`, 7000);
				console.error('Native backend failed', message);
				settle(null);
				return;
			}
			const output = stdout.trim();
			if (!output) {
				settle(null);
				return;
			}
			try {
				settle(JSON.parse(output) as T);
			} catch (error) {
				console.error('Failed to parse native backend JSON:', output, error);
				new Notice('Native backend returned invalid JSON', 7000);
				settle(null);
			}
		});
		child.stdin.write(JSON.stringify(payload));
		child.stdin.end();
	});
}

function showInstallResult(result: NativeInstallResponse, kind: 'plugin' | 'theme'): void {
	const installed = result.installed.length;
	const updated = result.updated.length;
	const skipped = result.skipped.length;
	const failed = result.errors.length;
	const parts = [`${installed} installed`, `${updated} updated`];
	if (skipped) parts.push(`${skipped} skipped`);
	if (failed) parts.push(`${failed} failed`);
	new Notice(`${kind === 'plugin' ? 'Plugin' : 'Theme'} batch finished: ${parts.join(', ')}`, 6000);
	if (failed) console.warn('Native operation errors', result.errors);
}

async function refreshNativePlugins(plugin: QuickPluginSwitcher): Promise<void> {
	const pluginManager = plugin.app.plugins as unknown as PluginManagerWithLoadManifests;
	await pluginManager.loadManifests?.();
	await plugin.installedUpdate();
}

async function refreshNativeThemes(plugin: QuickPluginSwitcher): Promise<void> {
	const customCss = (plugin.app as unknown as { customCss?: CustomCssWithLoadThemes }).customCss;
	await customCss?.loadThemes?.();
}

function allMissingPluginIds(plugin: QuickPluginSwitcher): string[] {
	const installed = new Set(
		Object.keys(plugin.settings.installed ?? {}).map((id) => id.toLowerCase())
	);
	return pluginRegistryPayload(plugin)
		.map((entry) => entry.id)
		.filter((id) => id !== plugin.manifest.id)
		.filter((id) => !installed.has(id.toLowerCase()));
}

async function allThemeNames(): Promise<string[]> {
	const registry = await themeRegistryPayload();
	return registry?.map((entry) => entry.name) ?? [];
}

export async function checkPluginUpdatesNative(
	plugin: QuickPluginSwitcher
): Promise<NativeCheckPluginUpdatesResponse | null> {
	if (!(await ensurePluginRegistry(plugin))) return null;
	return await runNativeBackend<NativeCheckPluginUpdatesResponse>(
		plugin,
		'check-plugin-updates',
		{
			...basePathPayload(plugin),
			selfPluginId: plugin.manifest.id,
			maxConcurrency: nativeBatchConcurrency(plugin),
			pluginRegistry: pluginRegistryPayload(plugin)
		}
	);
}

export async function updatePluginsNative(
	plugin: QuickPluginSwitcher,
	ids: string[]
): Promise<NativeInstallResponse | null> {
	if (!(await ensurePluginRegistry(plugin))) return null;
	const result = await runNativeBackend<NativeInstallResponse>(plugin, 'update-plugins', {
		...basePathPayload(plugin),
		ids,
		selfPluginId: plugin.manifest.id,
		maxConcurrency: nativeBatchConcurrency(plugin),
		pluginRegistry: pluginRegistryPayload(plugin)
	});
	if (!result) return null;
	await refreshNativePlugins(plugin);
	showInstallResult(result, 'plugin');
	return result;
}

export async function installMarketplacePluginsNative(
	plugin: QuickPluginSwitcher
): Promise<NativeInstallResponse | null> {
	if (!(await ensurePluginRegistry(plugin))) return null;
	const ids = allMissingPluginIds(plugin);
	if (!ids.length) {
		new Notice('All marketplace plugins are already installed', 3500);
		return null;
	}
	const result = await runNativeBackend<NativeInstallResponse>(plugin, 'install-plugins', {
		...basePathPayload(plugin),
		ids,
		selfPluginId: plugin.manifest.id,
		maxConcurrency: nativeBatchConcurrency(plugin),
		pluginRegistry: pluginRegistryPayload(plugin)
	});
	if (!result) return null;
	await refreshNativePlugins(plugin);
	showInstallResult(result, 'plugin');
	return result;
}

export async function checkThemeUpdatesNative(
	plugin: QuickPluginSwitcher
): Promise<NativeCheckThemeUpdatesResponse | null> {
	return await runNativeBackend<NativeCheckThemeUpdatesResponse>(
		plugin,
		'check-theme-updates',
		{
			...basePathPayload(plugin),
			maxConcurrency: nativeBatchConcurrency(plugin),
			themeRegistry: await themeRegistryPayload()
		}
	);
}

export async function updateThemesNative(
	plugin: QuickPluginSwitcher,
	themes: string[]
): Promise<NativeInstallResponse | null> {
	const result = await runNativeBackend<NativeInstallResponse>(plugin, 'update-themes', {
		...basePathPayload(plugin),
		themes,
		maxConcurrency: nativeBatchConcurrency(plugin),
		themeRegistry: await themeRegistryPayload()
	});
	if (!result) return null;
	await refreshNativeThemes(plugin);
	showInstallResult(result, 'theme');
	return result;
}

export async function installMarketplaceThemesNative(
	plugin: QuickPluginSwitcher
): Promise<NativeInstallResponse | null> {
	const themes = await allThemeNames();
	if (!themes.length) return null;
	const result = await runNativeBackend<NativeInstallResponse>(plugin, 'install-themes', {
		...basePathPayload(plugin),
		themes,
		maxConcurrency: nativeBatchConcurrency(plugin),
		themeRegistry: await themeRegistryPayload()
	});
	if (!result) return null;
	await refreshNativeThemes(plugin);
	showInstallResult(result, 'theme');
	return result;
}
