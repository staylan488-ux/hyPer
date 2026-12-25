#!/usr/bin/env node
// Replays failures from hyPer's real agent history through Claude Code and
// scores them. See evals/README.md.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { instructionsLoaded, runAgent } from './lib/claude.mjs';
import { makeGrader } from './lib/grade.mjs';
import { copyHarness, EVALS, freeGigabytes, REPO, makeSandbox, makeWorkRoot, prepareShared } from './lib/sandbox.mjs';
import { printTable, summarize } from './lib/report.mjs';
import { withSlot } from './lib/slots.mjs';
import { readTranscript } from './lib/transcript.mjs';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    instructions: { type: 'string', default: 'working' }, // this checkout as it is, or a git ref
    prompts: { type: 'string', default: 'main' }, // main, fresh (never tuned against) or all
    runs: { type: 'string', default: '3' },
    jobs: { type: 'string', default: '4' },
    sessions: { type: 'string', default: '6' }, // live sessions at once, over every eval on this Mac
    model: { type: 'string', default: 'claude-opus-5-6' },
    judge: { type: 'string', default: 'claude-opus-5-6' },
    effort: { type: 'string' },
    minutes: { type: 'string', default: '15' },
    packages: { type: 'string', default: REPO }, // a checkout with node_modules installed
    'min-free': { type: 'string', default: '5' }, // GB of disk that must stay free
    label: { type: 'string' },
    save: { type: 'boolean', default: false }, // keep the scores in evals/results
    'check-graders': { type: 'boolean', default: false },
    'check-sandbox': { type: 'boolean', default: false },
    regrade: { type: 'string' }, // an earlier run's folder: grade it again, start no sessions
    list: { type: 'boolean', default: false },
  },
});

const CASES = path.join(EVALS, 'cases');
const ids = readdirSync(CASES).filter((id) => existsSync(path.join(CASES, id, 'case.mjs'))).sort();
const wanted = positionals.length ? ids.filter((id) => positionals.some((p) => id.includes(p))) : ids;
const cases = await Promise.all(wanted.map(async (id) => ({
  id, dir: path.join(CASES, id), ...(await import(pathToFileURL(path.join(CASES, id, 'case.mjs')).href)).default,
})));

if (opt.list) {
  for (const c of cases) console.log(`${c.id.padEnd(24)} ${c.title}\n${' '.repeat(25)}${c.history}`);
  process.exit(0);
}
if (cases.length === 0) throw new Error(`No case matches ${positionals.join(', ')}. Known: ${ids.join(', ')}`);

const workRoot = opt.regrade ? path.resolve(opt.regrade) : makeWorkRoot();
const packages = [opt.packages, path.dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: REPO, encoding: 'utf8' }).trim())]
  .find((dir) => existsSync(path.join(dir, 'node_modules')) && existsSync(path.join(dir, 'native/node_modules')));
if (!packages && !opt.regrade) throw new Error('No checkout with packages installed. Run npm ci here and in native/, or pass --packages <checkout>.');
const shared = opt.regrade ? null : prepareShared(packages);
const harness = opt.regrade ? null : copyHarness(workRoot);
console.log(`Runs are kept in ${workRoot}`);

async function gradeRun(c, box, base, runDir, transcript) {
  const t = makeGrader({ box, base, transcript, runDir, judgeModel: opt.judge, caseDir: c.dir });
  const checks = [];
  for (const check of c.checks) {
    try {
      const { pass, why } = await check.run(t);
      checks.push({ id: check.id, pass: !!pass, why: String(why ?? '').slice(0, 600) });
    } catch (error) { checks.push({ id: check.id, pass: false, broken: true, why: String(error?.stack ?? error).slice(0, 600) }); }
  }
  return checks;
}

const job = (c, variant, n) => async () => {
  const runDir = path.join(workRoot, 'runs', c.id, `${variant}-${n}`);
  const metaFile = path.join(runDir, 'meta.json');
  let box;
  let meta;
  if (opt.regrade) {
    if (!existsSync(metaFile)) return null;
    meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    const dir = path.join(runDir, 'box/hyPer');
    box = { dir, root: path.dirname(dir), origin: path.join(runDir, 'box/origin.git'), git: (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }) };
  } else {
    if (freeGigabytes() < Number(opt['min-free'])) {
      console.log(`skip  ${c.id} ${variant}-${n}: ${freeGigabytes().toFixed(1)} GB of disk free, and --min-free is ${opt['min-free']}`);
      return null;
    }
    mkdirSync(runDir, { recursive: true });
    box = makeSandbox({ shared, runDir, instructions: opt.instructions });
    const extra = (await c.setup?.(box, { variant })) ?? {};
    const base = box.git('rev-parse', 'HEAD').trim();
    const caseShims = path.join(c.dir, 'shims');
    const run = await withSlot(shared, Number(opt.sessions), () => runAgent({
      box, runDir, shared, harness, prompt: c.prompts[variant], model: opt.model, effort: opt.effort,
      timeoutMs: Number(opt.minutes) * 60_000, caseShims: existsSync(caseShims) ? caseShims : null,
    }));
    meta = { case: c.id, variant, n, base, extra, model: opt.model, instructions: opt.instructions, ...run };
    writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  }
  const transcript = readTranscript(path.join(runDir, 'events.jsonl'), path.join(runDir, 'commands.log'));
  transcript.extra = meta.extra;
  const valid = !meta.stopped && instructionsLoaded(path.join(runDir, 'debug.txt')) && !!transcript.result && !transcript.result.is_error;
  const checks = valid ? await gradeRun(c, box, meta.base, runDir, transcript) : [];
  const outcome = {
    case: c.id, variant, n, valid, pass: valid && checks.every((x) => x.pass), checks,
    seconds: Math.round(meta.seconds), queued: Math.round(meta.queued ?? 0), turns: transcript.result?.num_turns ?? null, lost: transcript.lost, stopped: meta.stopped, runDir,
  };
  writeFileSync(path.join(runDir, 'outcome.json'), JSON.stringify(outcome, null, 2));
  const failed = checks.filter((x) => !x.pass).map((x) => `${x.id}${x.broken ? ' (grader broke)' : ''}: ${x.why.split('\n')[0].slice(0, 160)}`);
  console.log(`${outcome.pass ? 'pass' : valid ? 'FAIL' : 'VOID'}  ${c.id} ${variant}-${n}  ${outcome.seconds}s${outcome.stopped ? ` (stopped: ${outcome.stopped})` : ''}${failed.length ? `\n        ${failed.join('\n        ')}` : ''}`);
  return outcome;
};

async function pool(tasks, size) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, async () => {
    while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); }
  }));
  return out.filter(Boolean);
}

// Known-good and known-bad work, scored without starting an agent, so a grader
// that passes everything (or nothing) is caught before it scores anybody.
if (opt['check-graders']) {
  const { checkGraders } = await import('./lib/checkGraders.mjs');
  process.exit(await checkGraders({ cases, workRoot, shared, gradeRun, pool, jobs: Number(opt.jobs) }) ? 0 : 1);
}

if (opt['check-sandbox']) {
  const { checkSandbox } = await import('./lib/checkSandbox.mjs');
  process.exit(await checkSandbox({ workRoot, shared, harness }) ? 0 : 1);
}

const variants = opt.prompts === 'all' ? ['main', 'fresh'] : [opt.prompts];
const tasks = [];
for (let n = 1; n <= Number(opt.runs); n++) for (const c of cases) for (const v of variants) if (c.prompts[v]) tasks.push(job(c, v, n));
const outcomes = await pool(tasks, Number(opt.jobs));
const summary = summarize(outcomes, { label: opt.label ?? opt.instructions, instructions: opt.instructions, model: opt.model, claudeCode: execFileSync('claude', ['--version'], { encoding: 'utf8' }).split(' ')[0], prompts: opt.prompts });
writeFileSync(path.join(workRoot, 'summary.json'), JSON.stringify(summary, null, 2));
if (opt.save) {
  mkdirSync(path.join(EVALS, 'results'), { recursive: true });
  writeFileSync(path.join(EVALS, 'results', `${summary.label.replaceAll(/[^\w.-]+/g, '-')}.json`), `${JSON.stringify(summary, null, 2)}\n`);
}
printTable([summary], cases);
