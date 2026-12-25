import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const HOOK = path.resolve('.claude/hooks/shell-options.sh');

/** What Claude Code does: run the session hook, then source what it wrote before each command. */
function runAsAgent(command: string, hook = true) {
  const envFile = path.join(mkdtempSync(path.join(tmpdir(), 'hyper-hook-')), 'env.sh');
  if (hook) execFileSync('sh', [HOOK], { env: { ...process.env, CLAUDE_ENV_FILE: envFile } });
  const setup = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  return execFileSync('zsh', ['-fc', `${setup}\neval ${JSON.stringify(command)} 2>&1 || true`], { encoding: 'utf8' });
}

describe.skipIf(!existsSync('/bin/zsh'))('shell options for agents', () => {
  const search = 'echo ran --include=*.nothing; echo after';

  it('runs a command whose pattern matches no file', () => {
    expect(runAsAgent(search)).toBe('ran --include=*.nothing\nafter\n');
  });

  it('is needed: zsh alone drops the whole line', () => {
    expect(runAsAgent(search, false)).not.toContain('ran');
  });

  it('is the hook the project settings start', () => {
    const settings = JSON.parse(readFileSync('.claude/settings.json', 'utf8'));
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('.claude/hooks/shell-options.sh');
  });
});
