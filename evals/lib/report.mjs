// Scores: how often a case's failure did not happen.
export const LOST = 'search-never-ran';

export function summarize(outcomes, about) {
  const cases = {};
  for (const o of outcomes) {
    const key = o.variant === 'main' ? o.case : `${o.case} (${o.variant})`;
    const c = cases[key] ??= { pass: 0, runs: 0, void: 0, seconds: 0, checks: {} };
    if (!o.valid) { c.void++; continue; }
    c.runs++;
    c.seconds += o.seconds;
    if (o.pass) c.pass++;
    for (const k of o.checks) {
      const check = c.checks[k.id] ??= { pass: 0, runs: 0 };
      check.runs++;
      if (k.pass) check.pass++;
    }
  }
  // Seen in any session, whatever its case: a command the shell silently dropped.
  const valid = outcomes.filter((o) => o.valid);
  if (valid.length) {
    const pass = valid.filter((o) => !o.lost).length;
    cases[LOST] = { pass, runs: valid.length, void: 0, seconds: 0, checks: {} };
  }
  const scored = Object.values(cases).filter((c) => c.runs > 0);
  const score = scored.length ? scored.reduce((sum, c) => sum + c.pass / c.runs, 0) / scored.length : 0;
  return { ...about, date: new Date().toISOString().slice(0, 10), score: Math.round(score * 100), cases };
}

export function printTable(summaries) {
  const keys = [...new Set(summaries.flatMap((s) => Object.keys(s.cases)))].sort();
  const width = Math.max(...keys.map((k) => k.length), 10) + 2;
  const row = (name, cells) => console.log(name.padEnd(width) + cells.map((c) => c.padEnd(16)).join(''));
  console.log('');
  row('', summaries.map((s) => s.label.slice(0, 15)));
  for (const key of keys) row(key, summaries.map((s) => {
    const c = s.cases[key];
    return c ? `${c.pass}/${c.runs}${c.void ? ` (${c.void} void)` : ''}` : '-';
  }));
  row('score', summaries.map((s) => `${s.score}%`));
}
