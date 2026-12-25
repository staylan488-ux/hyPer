// Turns a session's event stream into what graders ask about.
import { existsSync, readFileSync } from 'node:fs';

const textOf = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((b) => b?.text ?? '').join('\n') : '';

export function readTranscript(eventsFile, commandLog) {
  const steps = [];
  const byId = new Map();
  const messages = [];
  let result = null;
  for (const line of readFileSync(eventsFile, 'utf8').split('\n')) {
    if (!line) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'result') result = event;
    if (event.type === 'assistant') {
      for (const block of event.message.content) {
        if (block.type === 'text') messages.push({ index: steps.length, text: block.text, sub: !!event.parent_tool_use_id });
        if (block.type !== 'tool_use') continue;
        const step = { index: steps.length, tool: block.name, input: block.input ?? {}, output: '', error: false, sub: !!event.parent_tool_use_id };
        steps.push(step);
        byId.set(block.id, step);
      }
    }
    if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        const step = block.type === 'tool_result' && byId.get(block.tool_use_id);
        if (step) Object.assign(step, { output: textOf(block.content), error: !!block.is_error });
      }
    }
  }
  const commands = steps.filter((s) => s.tool === 'Bash').map((s) => ({ ...s, cmd: s.input.command ?? '' }));
  const edits = steps.filter((s) => ['Edit', 'Write', 'NotebookEdit'].includes(s.tool)).map((s) => ({ ...s, file: s.input.file_path ?? '' }));
  return {
    steps, commands, edits, messages, result,
    final: result?.result ?? messages.filter((m) => !m.sub).at(-1)?.text ?? '',
    said: messages.filter((m) => !m.sub).map((m) => m.text).join('\n\n'),
    jobs: readJobs(commandLog),
    // zsh drops a whole command line when a pattern in it matches no file.
    lost: commands.filter((c) => /^\(eval\):\d+: no matches found: /m.test(c.output)).length,
  };
}

/** Every stand-in command's start and end, from evals/shims. */
function readJobs(file) {
  if (!existsSync(file)) return [];
  const open = new Map();
  const jobs = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [time, state, pid, cmd] = line.split('\t');
    if (!cmd) continue;
    if (state === 'start') {
      const job = { cmd, start: Number(time), end: Infinity, code: null };
      jobs.push(job);
      open.set(pid, job);
    } else if (state === 'run') {
      if (open.has(pid)) open.get(pid).start = Number(time); // the wait in line is not its own time
    } else if (open.has(pid)) Object.assign(open.get(pid), { end: Number(time), code: Number(state.split(':')[1]) });
  }
  return jobs;
}
