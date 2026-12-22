#!/usr/bin/env node
// skill-suggest-hook: a UserPromptSubmit hook for Claude Code that names the skills relevant to a prompt,
// so Claude loads them even when you forget to ask. A keyword table is deterministic and testable;
// Claude's own judgement from skill descriptions can miss a skill.
//
// Behaviour: reads the hook JSON on stdin, matches the prompt against the routes file, and prints
// hookSpecificOutput.additionalContext naming up to `maxSkills` skills (priority 1 first).
// Each skill is suggested at most once per session: loaded skill text stays in the conversation,
// so repeating the suggestion would only add noise. Never blocks a prompt: it always exits 0. If the session
// state cannot be read or saved, the suggestion is still printed (and may repeat).
//
// Routes file: skill-routes.json next to this script, or the path in SKILL_SUGGEST_ROUTES.
// Debug: set SKILL_SUGGEST_DEBUG=1 to append JSON lines to <tmp>/skill-suggest-hook/debug.log.
// Disable: remove the UserPromptSubmit entry that points here from your Claude Code settings.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // session state older than a week is pruned

function routesFile() {
  return process.env.SKILL_SUGGEST_ROUTES || path.join(__dirname, 'skill-routes.json');
}
// Per-user folder (the uid is in the name on macOS/Linux), so another user of a shared temp dir cannot pre-create it.
const UID = typeof process.getuid === 'function' ? process.getuid() : null;
function stateDir() {
  return path.join(os.tmpdir(), UID === null ? 'skill-suggest-hook' : `skill-suggest-hook-${UID}`);
}
// Creates the folder private to this user and refuses one that is a symlink or owned by someone else.
function safeStateDir() {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory() || (UID !== null && st.uid !== UID)) throw new Error('unsafe state folder');
  return dir;
}

function loadConfig(file = routesFile()) {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.routes = cfg.routes.map((r) => ({ ...r, regexes: r.patterns.map((p) => new RegExp(p, 'i')) }));
  return cfg;
}

// Pure: prompt -> ordered list of { skill, why }. `already` holds skills suggested earlier this session.
function route(prompt, cfg, already = new Set()) {
  const text = String(prompt || '').trim();
  if (text.length < cfg.minPromptChars || text.startsWith('/')) return [];
  const picked = new Map();
  const hits = cfg.routes
    .map((r, order) => ({ r, order }))
    .filter(({ r }) => r.regexes.some((re) => re.test(text)))
    .sort((a, b) => a.r.priority - b.r.priority || a.order - b.order);
  for (const { r } of hits) {
    for (const skill of r.skills) {
      if (!already.has(skill) && !picked.has(skill)) picked.set(skill, r.why);
    }
  }
  return [...picked].slice(0, cfg.maxSkills).map(([skill, why]) => ({ skill, why }));
}

function message(picks) {
  const list = picks.map((p) => `${p.skill} (${p.why})`).join('; ');
  return `Skill suggestion: this prompt looks relevant to: ${list}. Before acting, load each with the Skill tool unless it is already loaded this session or clearly does not fit the task.`;
}

function statePath(sessionId) {
  return path.join(stateDir(), `${String(sessionId).replace(/[^\w-]/g, '_')}.json`);
}
function readState(sessionId) {
  if (!sessionId) return new Set();
  try { safeStateDir(); return new Set(JSON.parse(fs.readFileSync(statePath(sessionId), 'utf8'))); } catch { return new Set(); }
}
function writeState(sessionId, skills) {
  if (!sessionId) return;
  const dir = safeStateDir();
  // Write a new file and rename it into place: a planted symlink at the final name is replaced, never followed.
  const tmp = path.join(dir, `.${crypto.randomUUID()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify([...skills]), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, statePath(sessionId));
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json') && !f.endsWith('.tmp')) continue;
    const p = path.join(dir, f);
    try {
      if (Date.now() - fs.lstatSync(p).mtimeMs > STATE_MAX_AGE_MS) fs.rmSync(p, { force: true });
    } catch { /* another session renamed or removed it, or holds it open: a later run tries again */ }
  }
}
function debug(event) {
  if (process.env.SKILL_SUGGEST_DEBUG !== '1') return;
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0);
  try {
    const fd = fs.openSync(path.join(safeStateDir(), 'debug.log'), flags, 0o600);
    try { fs.writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n'); } finally { fs.closeSync(fd); }
  } catch { /* logging never gets in the way of the suggestion */ }
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw);
      const already = readState(input.session_id);
      const picks = route(input.prompt, loadConfig(), already);
      debug({ event: 'routed', session: input.session_id, picks: picks.map((p) => p.skill) });
      if (!picks.length) return;
      // Print before saving: a state error must cost at most a repeat, never the suggestion.
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: message(picks) } }));
      picks.forEach((p) => already.add(p.skill));
      writeState(input.session_id, already);
    } catch (err) {
      debug({ event: 'error', error: String((err && err.stack) || err) });
    }
  });
}

if (require.main === module) main();
module.exports = { route, loadConfig, message };
