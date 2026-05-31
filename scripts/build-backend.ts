import { copyFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';

const pluginDir = process.cwd();
const backendDir = join(pluginDir, 'native', 'qps-backend');
const exeName = process.platform === 'win32' ? 'qps-backend.exe' : 'qps-backend';
const source = join(backendDir, 'target', 'release', exeName);
const destinationDir = join(pluginDir, 'backend');
const destination = join(destinationDir, exeName);

if (!existsSync(join(backendDir, 'Cargo.toml'))) {
	console.log('No native backend project found, skipping backend build.');
	process.exit(0);
}

const result = spawnSync('cargo', ['build', '--release'], {
	cwd: backendDir,
	stdio: 'inherit',
	windowsHide: true
});

if (result.status !== 0) {
	process.exit(result.status ?? 1);
}

await mkdir(destinationDir, { recursive: true });
await copyFile(source, destination);
console.log(`Native backend copied to ${destination}`);
