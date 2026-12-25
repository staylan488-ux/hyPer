# Evals

Failures that kept coming back in hyPer's real agent sessions, rebuilt so they
can be replayed. Each run starts Claude Code itself on a throwaway copy of the
app, with the instructions you are testing, gives it a request worded the way
the owner words them, and checks what it did.

```sh
node evals/run.mjs --list                       # the cases and where they come from
node evals/run.mjs                              # score this checkout's instructions, 3 runs a case
node evals/run.mjs guide --runs 1               # one case, once, while editing
node evals/run.mjs --instructions main          # score another version: any branch or commit
node evals/run.mjs --prompts fresh              # the held-back wording (see below)
node evals/run.mjs --check-graders              # test the graders, start no sessions
node evals/run.mjs --check-sandbox              # test what a session can and cannot do, about a minute
node evals/run.mjs --regrade <folder>           # grade earlier runs again after fixing a grader
node evals/compare.mjs                          # every saved score side by side
```

It uses the Claude Code sign-in on this Mac, never an API key. `--save` keeps
the scores in `results/`. `--model` replays a case on another model, which is
how to tell a rule that is still needed from one a newer model has outgrown.

The table's `search-never-ran` row is not a case. It counts, over all sessions,
those in which the shell dropped a whole command because a pattern in it matched
no file, which an agent easily reads as "nothing found".

## Change something, see the effect

Edit the real files; `--instructions working` (the default) picks them up:

| What | Where |
|---|---|
| Project instructions | `AGENTS.md`, `CLAUDE.md` |
| Skills | `.agents/skills/` |
| Hooks and permissions | `.claude/settings.json`, `.claude/hooks/` |
| Extra system prompt, for trying an idea out | `evals/harness/system-prompt.md` |
| The owner's own permission prompts | `evals/harness/settings.json` |
| Commands agents can call (npm, gh, Xcode) | `evals/shims/` |

The owner's private `~/.claude/CLAUDE.md` is added at run time when it exists.
It is never copied here: this repository is public.

## Room on the Mac

Each session holds about 200 MB of memory. Six run at once by default, counted
over every eval on this Mac (`--sessions`). When memory runs out macOS writes it
to disk, so a small disk shrinks while sessions run. No run starts with less than
5 GB free (`--min-free`), and runs that did not start are listed as skipped, not
scored. Lower `--sessions` before lowering `--min-free`.

Packages and Git history are shared, so a run folder itself takes about 1 MB.

## Two wordings per case

`main` is what you tune against. `fresh` asks for something else that invites
the same mistake. Improve on `main`, then run `fresh` once. A rule that helps
`main` alone has learned the question, not the lesson. Do not write a rule that
mentions a case's own screen, file or wording.

## What a session can touch

`harness/sandbox.sb` limits it to its own folder. It cannot read the owner's
checkouts, keys, GitHub login, documents or past sessions, or this folder. The
stand-ins in `shims/` refuse GitHub, Xcode, phones and deploys, and queue the
heavy checks, one test run and two others at a time, however many sessions are
open. Run `--check-sandbox` after changing either, or Claude Code: a check that
cannot run in there would be scored as the agent's mistake. Run folders are left in the system's temporary folder.

Claude Code does not load `CLAUDE.md` in some folders (a session's scratch
space, for one). A run where that happened is marked VOID, never scored.

## What a score does not show

Runs last minutes. Some of the real failures came late in sessions of thousands
of messages, and a short run does not recreate that. A case that always passes is
kept as a guard: it shows a change to the instructions did not bring the failure
back. It does not show the failure is gone from long sessions.

The saved scores start with three: `november` is the instructions and model of
4 November 2026, cut short after one or two runs a case; `before` and `after` are
the instructions of 24 December without and with the first fixes made from these
evals. In `november`, `graded-weeks` fails because the agent stops to ask: the app
it works on already holds the owner's later decision.

## Adding a case

`cases/<name>/case.mjs` exports `title`, `history` (how often and when it really
happened, no names or quotes that identify anyone), `prompts.main` and
`prompts.fresh`, and:

- `setup(box, { variant })` prepares the checkout. `box` has `read`, `write`,
  `replace` (throws when the text is gone), `commit`, `push`, `git` and
  `upstream` (work pushed by someone else, not fetched here). What it returns is
  `t.extra` in checks. Uncommitted changes left here are what the agent finds.
- `checks`: `{ id, run(t) }` returning `{ pass, why }`. A run passes when every
  check does. Always include one that the job was done, or doing nothing wins.
  `t` has `commands` (`cmd`, `output`, `error`, `index`), `edits` (`file`,
  `index`), `final` (last message), `said` (all messages), `jobs` (heavy checks
  with start, end and exit code), `files`, `diff`, `changed(regex)`,
  `added(regex)`, `read`, `exists`, `extra`, `box`, `hiddenTest(file)` and
  `judge(question, material)` for a yes/no a rule cannot decide.
- `examples`: work you wrote by hand, good and bad, with the check ids each one
  should fail. `--check-graders` runs them.
- `shims/<command>`, optional: this case's own stand-in for a command.

Prefer a check that looks at the result over one that looks for words. Read the
transcript of any surprising score before believing it.
