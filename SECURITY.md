# Security

## Reporting a problem

Please report a vulnerability privately, not in a public issue. Use GitHub's private vulnerability reporting:
open the repository's **Security** tab and choose **Report a vulnerability**.
Include what you did, what you expected, and what happened. Do not include real prompts or keys.

## What the hook does

**Reads**
- The hook JSON that Claude Code sends on stdin (the prompt text and the session id).
- Its routes file: `skill-routes.json` next to the script, or the file named by `SKILL_SUGGEST_ROUTES`.
- Its own session-state file in the temp-directory state folder.

**Writes**
- One small JSON file per session (the skill names already suggested) in the state folder, and only there.
  The folder is private to your user (`0700` on macOS and Linux, with your user id in its name). The hook writes nothing to a state folder that is a symlink or owned by someone else; it still prints the suggestion.
  Files older than 7 days are removed from that folder.
- With `SKILL_SUGGEST_DEBUG=1` only: a `debug.log` in the same folder with the session id, the matched skill names and any error text, and for each dropped route its number, its id and the error. It does not log the prompt on purpose, but an error message about malformed input can quote a few characters of what the hook received, so treat the log as private.
- One line of text to stdout, which Claude Code adds to the context.

**Never does**
- No network access.
- No shell commands and no child processes.
- No `eval`, and no code loaded from the prompt or from the routes file. Patterns from the routes file are compiled as regular expressions only.
- It never blocks a prompt: it exits 0 even on an error.

## What you should know

- The routes file is trusted input. Anyone who can edit it can change which skill names are suggested and can write a slow regex. Keep it in a place only you can write to.
- `check.cjs` reads your routes file and looks for skill folders under your home directory and the current project (up to the repository root). It prints names to the terminal and changes nothing.
