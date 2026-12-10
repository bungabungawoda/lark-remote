#!/usr/bin/env bun
/**
 * Code-halving SLOC budget.
 *
 * Metric is `wc -l` on production source: every `src/**\/*.ts` file except
 * `*.test.ts`. Tests get their own consolidation track; counting them here
 * would reward deleting assertions instead of code.
 *
 * Usage:
 *   bun scripts/code-halving/sloc-budget.ts          # report
 *   bun scripts/code-halving/sloc-budget.ts --check  # CI ratchet
 *   bun scripts/code-halving/sloc-budget.ts --update # lower baseline after a phase
 *   bun scripts/code-halving/sloc-budget.ts --json
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Budget {
  version: number;
  measuredAt: string;
  baseCommit: string;
  metric: string;
  tolerance: number;
  targetTotal: number;
  baseline: { total: number; modules: Record<string, number> };
  phases: Record<string, number>;
}

interface Measurement {
  total: number;
  modules: Record<string, number>;
  agentVertical: number;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const SRC = join(ROOT, 'src');
const BUDGET_PATH = join(HERE, 'budget.json');

const AGENT_VERTICAL_PREFIXES = ['runner/', 'session/', 'config/', 'router/config/'];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      continue;
    }
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(abs);
    }
  }
  return out;
}

function relPath(abs: string): string {
  return relative(SRC, abs).split(/[\\/]/).join('/');
}

function moduleOf(rel: string): string {
  const slash = rel.indexOf('/');
  return slash === -1 ? 'root' : rel.slice(0, slash);
}

function newlineCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function measure(): Measurement {
  const modules: Record<string, number> = {};
  let total = 0;
  let agentVertical = 0;

  for (const abs of walk(SRC)) {
    const rel = relPath(abs);
    const lines = newlineCount(readFileSync(abs, 'utf8'));
    const module = moduleOf(rel);
    modules[module] = (modules[module] ?? 0) + lines;
    total += lines;
    if (AGENT_VERTICAL_PREFIXES.some((prefix) => rel.startsWith(prefix))) {
      agentVertical += lines;
    }
  }

  return { total, modules, agentVertical };
}

function loadBudget(): Budget {
  return JSON.parse(readFileSync(BUDGET_PATH, 'utf8')) as Budget;
}

function sortModules(modules: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(modules).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

const nf = new Intl.NumberFormat('en-US');

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

function report(current: Measurement, budget: Budget): void {
  const rows = Object.entries(current.modules).sort(([, a], [, b]) => b - a);
  const moduleWidth = Math.max(6, ...rows.map(([name]) => name.length));

  console.log('lark-remote SLOC budget (src, excluding *.test.ts)');
  console.log(
    `${pad('module', moduleWidth)}  ${pad('now', 8)}  ${pad('baseline', 8)}  ${pad('delta', 8)}`,
  );
  for (const [name, actual] of rows) {
    const base = budget.baseline.modules[name];
    const delta = base === undefined ? 'new' : nf.format(actual - base);
    console.log(
      `${pad(name, moduleWidth)}  ${pad(nf.format(actual), 8)}  ${pad(base === undefined ? '-' : nf.format(base), 8)}  ${pad(delta, 8)}`,
    );
  }

  const goal = budget.targetTotal;
  const remaining = Math.max(0, current.total - goal);
  const deltaPct = ((current.total - goal) / current.total) * 100;
  const goalState =
    deltaPct <= 0 ? `${Math.abs(deltaPct).toFixed(1)}% under` : `${deltaPct.toFixed(1)}% over`;
  console.log(
    `${pad('TOTAL', moduleWidth)}  ${pad(nf.format(current.total), 8)}  ${pad(nf.format(budget.baseline.total), 8)}  ${pad(nf.format(current.total - budget.baseline.total), 8)}`,
  );
  console.log(
    `agent-vertical: ${nf.format(current.agentVertical)} (runner + session + config + router/config)`,
  );
  console.log(
    `goal: ${nf.format(goal)} (${goalState}, ${nf.format(remaining)} lines remaining)`,
  );
}

function check(current: Measurement, budget: Budget): number {
  const failures: string[] = [];
  const tolerance = budget.tolerance;

  if (current.total > budget.baseline.total + tolerance) {
    failures.push(
      `total ${nf.format(current.total)} > baseline ${nf.format(budget.baseline.total)}`,
    );
  }

  for (const [name, actual] of Object.entries(current.modules)) {
    const base = budget.baseline.modules[name];
    if (base === undefined) {
      failures.push(`${name}: no baseline entry (actual ${nf.format(actual)})`);
    } else if (actual > base + tolerance) {
      failures.push(`${name}: ${nf.format(actual)} > baseline ${nf.format(base)}`);
    }
  }

  if (failures.length > 0) {
    console.error('SLOC budget exceeded:');
    for (const failure of failures) console.error(`  - ${failure}`);
    console.error('If the growth is intentional, update the phase baseline with --update.');
    return 1;
  }

  console.log(`SLOC budget OK (${nf.format(current.total)} / ${nf.format(budget.baseline.total)})`);
  return 0;
}

function main(): void {
  const args = process.argv.slice(2);
  const budget = loadBudget();
  const current = measure();

  if (args.includes('--json')) {
    console.log(JSON.stringify({ ...current, budget }, null, 2));
    return;
  }
  if (args.includes('--update')) {
    const next: Budget = {
      ...budget,
      measuredAt: new Date().toISOString().slice(0, 10),
      baseline: {
        total: current.total,
        modules: sortModules(current.modules),
      },
    };
    writeFileSync(BUDGET_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(
      `budget updated: ${nf.format(budget.baseline.total)} -> ${nf.format(current.total)} lines`,
    );
    return;
  }

  report(current, budget);
  if (args.includes('--check')) {
    process.exitCode = check(current, budget);
  }
}

main();
