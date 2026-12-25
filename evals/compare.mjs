#!/usr/bin/env node
// Side-by-side scores: node evals/compare.mjs [results file ...] (default: all saved ones).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { printTable } from './lib/report.mjs';
import { EVALS } from './lib/sandbox.mjs';

const dir = path.join(EVALS, 'results');
const files = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f));
printTable(files.map((f) => JSON.parse(readFileSync(f, 'utf8'))).sort((a, b) => a.date.localeCompare(b.date)));
