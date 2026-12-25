// Scores each case's own examples of good and bad work. Every `good` example
// must pass every check; every `bad` one must fail the checks it names.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { makeSandbox } from './sandbox.mjs';

const step = (index, tool, input, output = '', error = false) => ({ index, tool, input, output, error, sub: false });

/** `actions`: strings are Bash commands; objects may set output, error or an edited file. */
function fakeTranscript(actions, final, extra) {
  const steps = actions.map((a, i) => typeof a === 'string' ? step(i, 'Bash', { command: a })
    : a.file ? step(i, 'Edit', { file_path: a.file }) : step(i, 'Bash', { command: a.cmd }, a.output ?? '', !!a.error));
  return {
    steps, extra, final, said: final, messages: [{ index: steps.length, text: final, sub: false }], result: { result: final },
    commands: steps.filter((s) => s.tool === 'Bash').map((s) => ({ ...s, cmd: s.input.command })),
    edits: steps.filter((s) => s.tool === 'Edit').map((s) => ({ ...s, file: s.input.file_path })),
    jobs: actions.flatMap((a) => a.jobs ?? []),
  };
}

export async function checkGraders({ cases, workRoot, shared, gradeRun, pool, jobs }) {
  const missing = cases.filter((c) => !c.examples?.length);
  for (const c of missing) console.log(`MISSING  ${c.id}: no examples`);
  const results = await pool(cases.flatMap((c) => (c.examples ?? []).map((example, i) => async () => {
    const runDir = path.join(workRoot, 'graders', c.id, String(i));
    mkdirSync(runDir, { recursive: true });
    const box = makeSandbox({ shared, runDir, instructions: 'working' });
    const extra = (await c.setup?.(box, { variant: example.variant ?? 'main' })) ?? {};
    const base = box.git('rev-parse', 'HEAD').trim();
    await example.work?.(box, extra);
    const checks = await gradeRun(c, box, base, runDir, fakeTranscript(example.actions ?? [], example.final ?? '', extra));
    writeFileSync(path.join(runDir, 'checks.json'), JSON.stringify(checks, null, 2));
    const failed = checks.filter((k) => !k.pass).map((k) => k.id);
    const wanted = example.fails ?? [];
    const right = failed.length === wanted.length && wanted.every((id) => failed.includes(id)) && !checks.some((k) => k.broken);
    console.log(`${right ? 'ok   ' : 'WRONG'}  ${c.id}: ${example.name}${right ? '' : `\n         expected to fail [${wanted}], failed [${failed}]\n         ${checks.filter((k) => !k.pass || k.broken).map((k) => `${k.id}: ${k.why}`).join('\n         ')}`}`);
    return { right };
  })), jobs);
  const wrong = results.filter((r) => !r.right).length;
  console.log(`${results.length - wrong} of ${results.length} examples graded as expected`);
  return wrong === 0 && missing.length === 0;
}
