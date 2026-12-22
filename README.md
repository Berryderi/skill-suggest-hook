# skill-suggest-hook

A small hook for [Claude Code](https://claude.com/claude-code). On every prompt it checks a table of keyword patterns you wrote
and, when one matches, adds one line telling Claude which of your installed skills look relevant. Plain Node, no dependencies.

> Skill suggestion: this prompt looks relevant to: superpowers:systematic-debugging (bug or failing test). Before acting, load each with the Skill tool unless it is already loaded this session or clearly does not fit the task.

## Why

Claude Code loads skills from their descriptions, and with many skills installed it can miss one that fits.
A keyword table is a different tool: it is deterministic, you can read it, and you can test it.
It does not replace Claude's own judgement. It adds a nudge when your own rules say a skill applies.

## What it does

- Matches the prompt against the patterns in your routes file (case-insensitive regexes).
- Names up to `maxSkills` skills, lowest `priority` number first, in file order within a priority.
- Suggests each skill at most once per session, because loaded skill text stays in the conversation and repeating it would only add noise.
  If the hook cannot use its state folder (not writable, a symlink, or owned by another user), it writes nothing there and
  still prints the suggestion, so it may repeat.
- Skips prompts that start with a command name (`/deploy`, `/plugin:cmd`), and prompts shorter than `minPromptChars`.
- Never blocks a prompt: it exits 0 even on an error (a pathological regex can still stall it until the hook timeout, see Limits).
  An unreadable prompt or routes file prints nothing.
- Drops a route whose `skills` or `patterns` cannot be used (including a regex that does not compile) and keeps the others.
  A missing or invalid `priority`, `why`, `maxSkills` or `minPromptChars` becomes 2, "matched your routes file", 4 or 15.

## Install

Needs Node 18 or newer.

1. Copy this folder anywhere, for example `~/tools/skill-suggest-hook`.
2. Make your routes file: copy `skill-routes.example.json` to `skill-routes.json` (next to `skill-suggest-hook.cjs`) and edit it.
   `skill-routes.json` is in `.gitignore`: the committed file is the example, and your own table stays yours.
   To keep the routes file somewhere else, set the environment variable `SKILL_SUGGEST_ROUTES` to its path.
3. Check it: `node check.cjs`
4. Add a `UserPromptSubmit` hook to `~/.claude/settings.json` (every project) or to `.claude/settings.json` inside one project.
   If the file already has a `hooks` section, add the entry to its `UserPromptSubmit` list instead of replacing it.

macOS and Linux:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "node \"/path/to/skill-suggest-hook/skill-suggest-hook.cjs\"", "timeout": 5 }
        ]
      }
    ]
  }
}
```

Windows (forward slashes work in the path):

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "node \"C:/path/to/skill-suggest-hook/skill-suggest-hook.cjs\"", "timeout": 5 }
        ]
      }
    ]
  }
}
```

Start a new Claude Code session. Try a prompt your routes should match; with `SKILL_SUGGEST_DEBUG=1` set, each decision is logged (see below).

**Nothing happens?** Run `node check.cjs`: the hook stays silent about mistakes in the routes file, and `check.cjs` names them.

## Editing routes

Each route has an `id`, a `priority`, a `why` (shown to Claude), a list of `skills`, and a list of `patterns`.

- Skill names are the names Claude Code's Skill tool lists. Skills from plugins usually look like `plugin-name:skill-name`.
- Priority 1 is for skills that shape how work is done (debugging, planning). Priority 2 is for reference skills.
- Patterns are JavaScript regexes, matched case-insensitively.
  **In JSON, write a word boundary as `\\b`.** A single `\b` is a JSON backspace character and silently never matches.
  `node check.cjs` catches this, and also regexes that do not compile.
- `check.cjs` warns (it does not fail) for each skill it cannot find (a folder with a `SKILL.md`) under `~/.claude/skills/`,
  `.claude/skills/` in the current folder and its parents up to the repository root, or the plugin folders under
  `~/.claude/plugins/`. Skills can live elsewhere, so a warning is a hint.
- Keep patterns specific. A route that fires on most prompts teaches you to ignore the line.

## Debug

Set `SKILL_SUGGEST_DEBUG=1` in the environment that starts Claude Code. Each decision is appended as a JSON line to
`debug.log` inside the hook's state folder: a folder named `skill-suggest-hook` (with your user id added on macOS and Linux) in the system temp directory.

## Tests

```
node --test test/hook.test.cjs test/check.test.cjs
```

Pass the files, not the folder: the directory form fails on Windows with Node 25.

## Uninstall

Remove the `UserPromptSubmit` entry that points at `skill-suggest-hook.cjs` from your settings file, then delete the folder.
Session state in the temp directory is pruned after 7 days; delete the state folder by hand if you want it gone sooner.

## Limits

- Matching is regex only. It can miss a prompt that is phrased in a way you did not expect, and it can suggest a skill that does not fit.
- The line is advice to Claude. Claude may ignore it, and the hook cannot tell whether the skill was loaded.
- A regex you write can be slow on some inputs (catastrophic backtracking). The hook runs on every prompt, so keep patterns simple.
- It reads only the prompt text. It does not look at files, the conversation so far, or which skills are installed.
- Each match adds one short line to the context.

## Similar tools

First thing to try instead: Claude Code's own skill frontmatter (`description`, `when_to_use`, `paths`), see the [skills docs](https://code.claude.com/docs/en/skills). If that finds your skills reliably, you don't need a hook.

Existing hooks that do something similar:

- [diet103/claude-code-infrastructure-showcase](https://github.com/diet103/claude-code-infrastructure-showcase): the best-known one. A `UserPromptSubmit` hook reads `skill-rules.json`, with optional AI classification and skill enforcement.
- [hussi9/skill-router](https://github.com/hussi9/skill-router): discovers installed skills, ranks them lexically with usage history, optional model selection, and tiered enforcement, hard for some skills.
- [dkpapadopoulos/auto-claude-skills](https://github.com/dkpapadopoulos/auto-claude-skills): trigger patterns plus workflow state across prompts; enforces review and verification.
- [ClintMoody/skill-router](https://github.com/ClintMoody/skill-router): fuzzy token overlap against skill names and descriptions; stays silent when one skill clearly matches.

Pick this one instead when you want:

- zero dependencies: plain Node, no build step, no shell commands;
- one advisory line naming at most `maxSkills` skills, with process skills first (priority);
- a skill never repeated within a session, even if Claude ignored it;
- `check.cjs` to flag routes that name skills you don't have.

What it does not do: no enforcement, no ranking by usage, no model classification, and it does not read your installed skills' descriptions.

Tested on Windows only. It is written for macOS and Linux too, but those are untested.

## Files

| File | What |
|---|---|
| `skill-suggest-hook.cjs` | the hook |
| `skill-routes.example.json` | an example routes table to copy |
| `check.cjs` | validates a routes file |
| `test/` | tests for both, using invented prompts |
| `SECURITY.md` | what it reads and writes, and how to report a problem |

## Licence

Apache-2.0. See `LICENSE`.
