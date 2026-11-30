import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const workflowDirectory = resolve('.github/workflows');
const workflowFiles = (await readdir(workflowDirectory))
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .sort();
const violations = [];

for (const file of workflowFiles) {
  const contents = await readFile(resolve(workflowDirectory, file), 'utf8');
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    const match = line.match(/^\s*uses:\s*([^\s#]+)/);
    if (!match) continue;

    const reference = match[1];
    if (reference.startsWith('./')) continue;
    const separator = reference.lastIndexOf('@');
    const revision = separator < 0 ? '' : reference.slice(separator + 1);
    if (!/^[a-f0-9]{40}$/i.test(revision)) {
      violations.push(`${file}:${index + 1} ${reference}`);
    }
  }
}

if (violations.length > 0) {
  console.error('GitHub Actions must be pinned to full 40-character commit SHAs:');
  for (const violation of violations) console.error(` - ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`Verified full-SHA pins for all Actions in ${workflowFiles.length} workflow files.`);
}
