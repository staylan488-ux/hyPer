#!/bin/sh
# Claude Code runs commands in zsh, which refuses a whole command line when a
# pattern in it matches no file. `grep -r name src --include=*.ts` then never
# runs, and that reads as "found nothing". This passes such a pattern through
# unchanged, as bash does. evals/ counts how often it happens (search-never-ran).
[ -n "$CLAUDE_ENV_FILE" ] && echo 'if [ -n "$ZSH_VERSION" ]; then setopt no_nomatch; fi' >> "$CLAUDE_ENV_FILE"
exit 0
