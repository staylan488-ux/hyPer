import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app.ts');
const ran = new WeakMap();

/**
 * One check's answer from a hidden test that draws whole screens (app.ts). The
 * file runs once however many checks ask. Only a failed expectation is the
 * agent's; anything else means the test could not run, and says so.
 */
export function screenTest(file, name) {
  return (t) => {
    let result = ran.get(t);
    if (!result) {
      copyFileSync(app, path.join(t.box.dir, 'tests/zz_eval_app.ts'));
      ran.set(t, result = t.hiddenTest(file));
    }
    const test = result.tests.find((each) => each.name === name);
    if (!test) throw new Error(`The hidden test did not run: ${result.error ?? 'no such test'}`);
    if (!test.pass && !test.why.startsWith('AssertionError')) throw new Error(`The screen did not open: ${test.why}`);
    return { pass: test.pass, why: test.pass ? 'as it should' : test.why.split('\n')[0].replace('AssertionError: ', '') };
  };
}
