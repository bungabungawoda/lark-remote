import fs from 'node:fs';
import path from 'node:path';
import { spawnProcess, spawnProcessSync } from '../src/platform/spawn.js';
import {
  selectSuitesForChanges,
  type TestSuiteMap,
} from './test-suite-selection.js';

const root = path.resolve(import.meta.dirname, '..');
const classification = JSON.parse(
  fs.readFileSync(path.join(root, 'test-classification.json'), 'utf8'),
) as Record<string, string[]>;
const sourceMap = JSON.parse(
  fs.readFileSync(path.join(root, 'test-source-map.json'), 'utf8'),
) as TestSuiteMap;

function git(args: string[]): string {
  const result = spawnProcessSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(String(result.stderr));
    process.exit(result.status ?? 1);
  }
  return String(result.stdout);
}

function changedFiles(base?: string): string[] {
  const files = new Set<string>();
  const diffRanges = base ? [`${base}...HEAD`, 'HEAD'] : ['HEAD'];
  for (const range of diffRanges) {
    for (const line of git(['diff', '--name-only', range]).split(/\r?\n/)) {
      if (line.trim()) files.add(line.trim());
    }
  }
  for (const line of git(['ls-files', '--others', '--exclude-standard']).split(/\r?\n/)) {
    if (line.trim()) files.add(line.trim());
  }
  return [...files].sort();
}

function parseBase(args: string[]): string | undefined {
  const index = args.indexOf('--base');
  if (index === -1) return undefined;
  const base = args[index + 1];
  if (!base) throw new Error('--base requires a git ref');
  return base;
}

const args = process.argv.slice(2);
const base = parseBase(args);
const dryRun = args.includes('--dry-run');
const selection = selectSuitesForChanges(changedFiles(base), classification, sourceMap);

if (selection.reasons.length === 0) {
  console.log('No source or test changes require a suite run.');
  process.exit(0);
}

console.log(`Selected ${selection.full ? 'full test suite' : selection.suites.join(', ')}`);
for (const reason of selection.reasons) console.log(`  ${reason}`);
if (dryRun || selection.suites.length === 0) process.exit(0);

const projectArgs = selection.suites.flatMap((suite) => ['--project', suite]);
const child = spawnProcess(
  process.execPath,
  ['node_modules/vitest/vitest.mjs', 'run', ...projectArgs],
  { cwd: root, stdio: 'inherit' },
);
child.once('error', (error) => {
  console.error(error);
  process.exit(1);
});
child.once('exit', (code, signal) => {
  if (signal) {
    console.error(`Vitest terminated by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
