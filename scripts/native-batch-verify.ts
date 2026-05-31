import { mkdtemp, mkdir, readFile, rm, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';

interface PluginRegistryEntry {
	id: string;
	name: string;
	repo: string;
}

interface ThemeRegistryEntry {
	name: string;
	repo: string;
}

interface InstallResponse {
	ok: boolean;
	installed: unknown[];
	updated: unknown[];
	skipped: unknown[];
	errors: string[];
}

const PLUGIN_SAMPLE_SIZE = 30;
const THEME_SAMPLE_SIZE = 15;
const COMMUNITY_PLUGINS_URL =
	'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json';
const COMMUNITY_THEMES_URL =
	'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-css-themes.json';

const tokenPath = join(process.cwd(), 'github_key.txt');
const githubToken = existsSync(tokenPath)
	? (await readFile(tokenPath, 'utf8')).trim()
	: '';

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson<T>(url: string): Promise<T> {
	let lastError: unknown;
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		try {
			const response = await fetch(url, {
				headers: {
					'User-Agent': 'quick-plugin-switcher-verify',
					...(githubToken ? { Authorization: `Bearer ${githubToken}` } : {})
				}
			});
			if (!response.ok) {
				throw new Error(`GET ${url} failed with HTTP ${response.status}`);
			}
			return (await response.json()) as T;
		} catch (error) {
			lastError = error;
			if (attempt === 3) break;
			await sleep(attempt * 1000);
		}
	}
	throw lastError;
}

function backendExecutable(): string {
	const exeName = process.platform === 'win32' ? 'qps-backend.exe' : 'qps-backend';
	const candidates = [
		join(process.cwd(), 'backend', exeName),
		join(process.cwd(), 'native', 'qps-backend', 'target', 'release', exeName)
	];
	const found = candidates.find((candidate) => existsSync(candidate));
	if (!found) {
		throw new Error('Native backend executable not found. Run npm run build:backend first.');
	}
	return found;
}

function runBackend<T>(
	executable: string,
	command: string,
	payload: Record<string, unknown>
): T {
	const result = spawnSync(executable, [command], {
		input: JSON.stringify(payload),
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
		windowsHide: true
	});
	if (result.status !== 0) {
		throw new Error(
			`${command} failed with ${result.status}\nSTDERR:\n${result.stderr}\nSTDOUT:\n${result.stdout}`
		);
	}
	return JSON.parse(result.stdout.trim()) as T;
}

async function assertFile(path: string): Promise<void> {
	const info = await stat(path);
	if (!info.isFile() || info.size === 0) {
		throw new Error(`Expected non-empty file: ${path}`);
	}
}

async function main(): Promise<void> {
	const executable = backendExecutable();
	const plugins = await fetchJson<PluginRegistryEntry[]>(COMMUNITY_PLUGINS_URL);
	const themes = await fetchJson<ThemeRegistryEntry[]>(COMMUNITY_THEMES_URL);
	const pluginSample = plugins.slice(0, PLUGIN_SAMPLE_SIZE);
	const themeSample = themes.slice(0, THEME_SAMPLE_SIZE);
	const root = await mkdtemp(join(tmpdir(), 'qps-native-verify-'));
	const obsidianDir = join(root, '.obsidian');
	const pluginsDir = join(obsidianDir, 'plugins');
	const themesDir = join(obsidianDir, 'themes');

	try {
		await mkdir(pluginsDir, { recursive: true });
		await mkdir(themesDir, { recursive: true });
		const basePayload = {
			obsidianDir,
			pluginsDir,
			themesDir,
			githubToken: githubToken || undefined,
			maxConcurrency: 6
		};

		console.log(`Verifying ${pluginSample.length} plugins...`);
		const pluginResult = runBackend<InstallResponse>(executable, 'install-plugins', {
			...basePayload,
			ids: pluginSample.map((plugin) => plugin.id),
			pluginRegistry: pluginSample
		});
		if (!pluginResult.ok) {
			throw new Error(`Plugin verification failed: ${pluginResult.errors.join('\n')}`);
		}
		for (const plugin of pluginSample) {
			await assertFile(join(pluginsDir, plugin.id, 'manifest.json'));
			await assertFile(join(pluginsDir, plugin.id, 'main.js'));
		}

		console.log(`Verifying ${themeSample.length} themes...`);
		const themeResult = runBackend<InstallResponse>(executable, 'install-themes', {
			...basePayload,
			themes: themeSample.map((theme) => theme.name),
			themeRegistry: themeSample
		});
		if (!themeResult.ok) {
			throw new Error(`Theme verification failed: ${themeResult.errors.join('\n')}`);
		}
		const installedThemeCount =
			themeResult.installed.length + themeResult.updated.length + themeResult.skipped.length;
		if (installedThemeCount !== themeSample.length) {
			throw new Error(
				`Expected ${themeSample.length} theme outcomes, got ${installedThemeCount}`
			);
		}

		console.log(
			`Native batch verification passed: ${pluginSample.length} plugins, ${themeSample.length} themes`
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
