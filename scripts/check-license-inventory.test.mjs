import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const checkerPath = fileURLToPath(new URL('./check-license-inventory.mjs', import.meta.url));

async function checkInventory(t, inventory) {
  const directory = await mkdtemp(join(tmpdir(), 'license-inventory-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inventoryPath = join(directory, 'licenses.json');
  await writeFile(inventoryPath, JSON.stringify(inventory), 'utf8');
  return spawnSync(process.execPath, [checkerPath, inventoryPath], { encoding: 'utf8' });
}

test('accepts whichever reviewed platform-specific LGPL packages are installed', async (t) => {
  for (const packages of [
    ['@img/sharp-libvips-linux-x64'],
    ['@img/sharp-libvips-linuxmusl-x64'],
    ['@img/sharp-libvips-linux-x64', '@img/sharp-libvips-linuxmusl-x64'],
  ]) {
    await t.test(packages.join(', '), async (t) => {
      const result = await checkInventory(t, {
        'LGPL-3.0-or-later': packages.map((name) => ({ name })),
      });

      assert.equal(result.status, 0, result.stderr);
    });
  }
});

test('rejects packages outside the narrowly reviewed LGPL allowlist', async (t) => {
  const result = await checkInventory(t, {
    'LGPL-3.0-or-later': [{ name: '@img/sharp-libvips-linux-x64' }, { name: 'unreviewed-package' }],
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unreviewed license expressions:\s+- LGPL-3\.0-or-later/);
});
