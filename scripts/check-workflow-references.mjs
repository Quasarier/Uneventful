import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

const root = process.cwd();
const workflowDirectory = resolve(root, '.github/workflows');
const workflowFiles = readdirSync(workflowDirectory)
  .filter((name) => /\.(?:yml|yaml)$/.test(name))
  .sort();
const trackedFiles = new Set(
  execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean),
);
const worktreeStatus = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
  cwd: root,
  encoding: 'utf8',
});
const untrackedFiles = worktreeStatus.split(/\r?\n/).filter((line) => line.startsWith('??'));
if (untrackedFiles.length > 0) {
  console.error('!!! WARNING: untracked files exist before CI/local tests start !!!');
  for (const file of untrackedFiles) console.error(` ${file}`);
}

const referencePattern = /\b(?:scripts|load-tests|tests\/load)\/[A-Za-z0-9._/-]+/g;
const relativeImportPattern = /\b(?:from\s*|import\s*\(|require\()\s*['"](\.{1,2}\/[^'"]+)['"]/g;
const pendingFiles = workflowFiles.map((name) => resolve(workflowDirectory, name));
const scannedFiles = new Set();
const referencedFiles = new Set();

while (pendingFiles.length > 0) {
  const file = pendingFiles.pop();
  if (!file || scannedFiles.has(file)) continue;
  scannedFiles.add(file);

  const contents = readFileSync(file, 'utf8');
  for (const match of contents.matchAll(referencePattern)) {
    const reference = match[0];
    referencedFiles.add(reference);
    const referencedPath = resolve(root, reference);
    if (/^(?:scripts|load-tests|tests\/load)\//.test(reference) && existsSync(referencedPath)) {
      pendingFiles.push(referencedPath);
    }
  }
  for (const match of contents.matchAll(relativeImportPattern)) {
    const importedFile = resolve(dirname(file), match[1]);
    const repositoryPath = relative(root, importedFile);
    if (repositoryPath.startsWith(`..${sep}`)) continue;
    const normalizedPath = repositoryPath.split(sep).join('/');
    if (/^(?:scripts|load-tests|tests\/load)\//.test(normalizedPath) && existsSync(importedFile)) {
      referencedFiles.add(normalizedPath);
      pendingFiles.push(importedFile);
    }
  }
}

let hasMissingReferences = false;
for (const file of [...referencedFiles].sort()) {
  if (!trackedFiles.has(file)) {
    console.error(`Workflow-referenced file is not tracked by Git: ${file}`);
    hasMissingReferences = true;
  }
  if (!existsSync(resolve(root, file))) {
    console.error(`Workflow-referenced file is missing from the worktree: ${file}`);
    hasMissingReferences = true;
  }
}

console.log(`Workflow-referenced local files checked: ${referencedFiles.size}`);
if (hasMissingReferences) process.exitCode = 1;
