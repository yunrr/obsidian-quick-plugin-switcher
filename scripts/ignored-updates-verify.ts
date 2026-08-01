import assert from 'node:assert/strict';
import { isUpdateIgnored } from '../src/utils.ts';

const ignoredUpdates: IgnoredUpdatePlugin[] = [
	{ id: 'kept-after-uninstall', name: 'Kept after uninstall' }
];

assert.equal(isUpdateIgnored(ignoredUpdates, 'kept-after-uninstall'), true);
assert.equal(isUpdateIgnored(ignoredUpdates, 'other-plugin'), false);

const reloaded = JSON.parse(JSON.stringify(ignoredUpdates)) as IgnoredUpdatePlugin[];
assert.equal(isUpdateIgnored(reloaded, 'kept-after-uninstall'), true);

console.log('Ignored updates verification passed.');
