#!/usr/bin/env node
// skill-picker: a UserPromptSubmit hook for Claude Code that names the skills relevant to a prompt,
// so Claude loads them even when you forget to ask. A keyword table is deterministic and testable;
// Claude's own judgement from skill descriptions can miss a skill.
//
// Behaviour: reads the hook JSON on stdin, matches the prompt against the routes file, and prints
// hookSpecificOutput.additionalContext naming up to `maxSkills` skills (priority 1 first).
// Each skill is suggested at most once per session: loaded skill text stays in the conversation,
// so repeating the suggestion would only add noise. Never blocks a prompt: any error exits 0 silently.
//
// Routes file: skill-routes.json next to this script, or the path in SKILL_PICKER_ROUTES.
// Debug: set SKILL_PICKER_DEBUG=1 to append JSON lines to <tmp>/claude-skill-picker/debug.log.
// Disable: remove the UserPromptSubmit entry that points here from your Claude Code settings.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // session state older than a week is pruned

function routesFile() {
  return process.env.SKILL_PICKER_ROUTES || path.join(__dirname, 'skill-routes.json');
}
function stateDir() {
  return path.join(os.tmpdir(), 'claude-skill-picker');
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
  return `Skill picker: this prompt looks relevant to: ${list}. Before acting, load each with the Skill tool unless it is already loaded this session or clearly does not fit the task.`;
}

function statePath(sessionId) {
  return path.join(stateDir(), `${String(sessionId).replace(/[^\w-]/g, '_')}.json`);
}
function readState(sessionId) {
  if (!sessionId) return new Set();
  try { return new Set(JSON.parse(fs.readFileSync(statePath(sessionId), 'utf8'))); } catch { return new Set(); }
}
function writeState(sessionId, skills) {
  if (!sessionId) return;
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(statePath(sessionId), JSON.stringify([...skills]));
  for (const f of fs.readdirSync(stateDir())) {
    const p = path.join(stateDir(), f);
    if (f.endsWith('.json') && Date.now() - fs.statSync(p).mtimeMs > STATE_MAX_AGE_MS) fs.rmSync(p, { force: true });
  }
}
function debug(event) {
  if (process.env.SKILL_PICKER_DEBUG !== '1') return;
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.appendFileSync(path.join(stateDir(), 'debug.log'), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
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
      picks.forEach((p) => already.add(p.skill));
      writeState(input.session_id, already);
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: message(picks) } }));
    } catch (err) {
      try { debug({ event: 'error', error: String((err && err.stack) || err) }); } catch { /* never block the prompt */ }
    }
  });
}

if (require.main === module) main();
module.exports = { route, loadConfig, message };
