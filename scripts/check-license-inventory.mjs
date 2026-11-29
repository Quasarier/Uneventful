import { readFile } from 'node:fs/promises';

const inventoryPath = process.argv[2];
if (!inventoryPath) {
  console.error('Usage: node scripts/check-license-inventory.mjs <pnpm-license-json>');
  process.exit(2);
}

const contents = (await readFile(inventoryPath, 'utf8')).replace(/^\uFEFF/, '');
const inventory = JSON.parse(contents);
const reviewedExpressions = new Set([
  '0BSD',
  'Apache-2.0',
  'Apache-2.0 AND LGPL-3.0-or-later',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BlueOak-1.0.0',
  'CC-BY-4.0',
  'CC0-1.0',
  'EPL-2.0',
  'ISC',
  'MIT',
  'MIT and ISC',
  'MIT OR Apache-2.0',
  'MIT OR CC0-1.0',
  'MPL-2.0',
  'Python-2.0',
  'Unlicense',
  '(MIT OR Apache-2.0)',
  '(MIT OR CC0-1.0)',
]);
// These binaries are unmodified, server-side, dynamically linked; notice retained.
const reviewedPackagesByExpression = new Map([
  [
    'LGPL-3.0-or-later',
    new Set(['@img/sharp-libvips-linux-x64', '@img/sharp-libvips-linuxmusl-x64']),
  ],
]);
const expressions = Object.keys(inventory).sort();
const unreviewed = expressions.filter((expression) => {
  if (reviewedExpressions.has(expression)) return false;
  const reviewedPackages = reviewedPackagesByExpression.get(expression);
  if (!reviewedPackages) return true;
  const installedPackages = inventory[expression].map((pkg) => pkg.name).sort();
  const expectedPackages = [...reviewedPackages].sort();
  return (
    installedPackages.length !== expectedPackages.length ||
    installedPackages.some((name, index) => name !== expectedPackages[index])
  );
});

console.log(`License expressions found: ${expressions.length}`);
for (const expression of expressions) {
  const packages = inventory[expression];
  console.log(`${expression}: ${packages.length} package(s)`);
  if (expression.includes('LGPL')) {
    for (const pkg of packages) console.log(`  review: ${pkg.name}`);
  }
}

if (unreviewed.length > 0) {
  console.error('Unreviewed license expressions:');
  for (const expression of unreviewed) console.error(` - ${expression}`);
  process.exitCode = 1;
}
