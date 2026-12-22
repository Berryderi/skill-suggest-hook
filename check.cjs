#!/usr/bin/env node
// Validates a skill-suggest-hook routes file.
// Usage: node check.cjs [routes-file]     (default: SKILL_SUGGEST_ROUTES, else skill-routes.json next to this script)
// Errors (exit 1): bad JSON, missing fields, a regex that does not compile, a "\b" that JSON turned into a backspace.
// Warnings (exit 0): a skill name that is not found in your skill folders. A warning is only a hint:
// skills can live in places this script does not look.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BACKSPACE = '\u0008'; // what "\b" becomes after JSON.parse
const MAX_PLUGIN_DIRS = 5000; // stop walking a huge plugin folder

function isObject(x) { return x && typeof x === 'object' && !Array.isArray(x); }

// Pure: returns { errors: [], skills: Set } for a parsed routes object.
function checkConfig(cfg) {
  const errors = [];
  const skills = new Set();
  if (!isObject(cfg)) return { errors: ['the file must contain a JSON object'], skills };
  if (!Number.isInteger(cfg.maxSkills) || cfg.maxSkills < 1) errors.push('maxSkills must be a whole number of 1 or more');
  if (!Number.isInteger(cfg.minPromptChars) || cfg.minPromptChars < 0) errors.push('minPromptChars must be a whole number of 0 or more');
  if (!Array.isArray(cfg.routes) || cfg.routes.length === 0) {
    errors.push('routes must be a non-empty array');
    return { errors, skills };
  }
  cfg.routes.forEach((r, i) => {
    const where = `route ${i + 1}${r && r.id ? ` (${r.id})` : ''}`;
    if (!isObject(r)) { errors.push(`${where}: must be an object`); return; }
    if (typeof r.id !== 'string' || !r.id) errors.push(`${where}: id must be a non-empty string`);
    if (typeof r.priority !== 'number') errors.push(`${where}: priority must be a number (1 = first)`);
    if (typeof r.why !== 'string' || !r.why) errors.push(`${where}: why must be a non-empty string`);
    if (!Array.isArray(r.skills) || r.skills.length === 0 || r.skills.some((s) => typeof s !== 'string' || !s)) {
      errors.push(`${where}: skills must be a non-empty array of names`);
    } else {
      r.skills.forEach((s) => skills.add(s));
    }
    if (!Array.isArray(r.patterns) || r.patterns.length === 0) {
      errors.push(`${where}: patterns must be a non-empty array of regex strings`);
      return;
    }
    r.patterns.forEach((p, j) => {
      if (typeof p !== 'string') { errors.push(`${where}, pattern ${j + 1}: must be a string`); return; }
      if (p.includes(BACKSPACE)) {
        errors.push(`${where}, pattern ${j + 1}: contains a backspace character. A single "\\b" in JSON is a backspace and never matches; write "\\\\b" for a word boundary`);
      }
      try { new RegExp(p, 'i'); } catch (e) { errors.push(`${where}, pattern ${j + 1}: does not compile (${e.message})`); }
    });
  });
  return { errors, skills };
}

// Claude Code reads .claude/skills in the starting folder and in each parent up to the repository root.
// Outside a repository, only the starting folder is checked.
function projectSkillDirs(cwd) {
  const dirs = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.push(path.join(dir, '.claude', 'skills'));
    if (fs.existsSync(path.join(dir, '.git'))) return dirs;
    if (dir === path.dirname(dir)) return dirs.slice(0, 1);
  }
}

const isSkill = (dir) => fs.existsSync(path.join(dir, 'SKILL.md'));

// Folders where a skill called `name` may live. A plugin skill "plugin:skill" is looked up as "skill".
function skillRoots(home = os.homedir(), cwd = process.cwd()) {
  return {
    flat: [path.join(home, '.claude', 'skills'), ...projectSkillDirs(cwd)],
    plugins: path.join(home, '.claude', 'plugins'),
  };
}

function hasSkill(name, roots, pluginIndex) {
  const bare = name.includes(':') ? name.split(':').pop() : name;
  const inFlat = roots.flat.some((dir) => isSkill(path.join(dir, bare)));
  return inFlat || pluginIndex.has(bare);
}

// Names of every skill directory (one with a SKILL.md) inside a folder called "skills" under the plugins folder.
function indexPluginSkills(pluginsDir) {
  const found = new Set();
  let visited = 0;
  const walk = (dir, insideSkills, depth) => {
    if (depth > 8 || visited++ > MAX_PLUGIN_DIRS) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      if (insideSkills && isSkill(path.join(dir, e.name))) found.add(e.name);
      walk(path.join(dir, e.name), e.name === 'skills', depth + 1);
    }
  };
  walk(pluginsDir, false, 0);
  return found;
}

function missingSkills(skills, roots) {
  const pluginIndex = indexPluginSkills(roots.plugins);
  return [...skills].filter((s) => !hasSkill(s, roots, pluginIndex));
}

function main() {
  const file = process.argv[2] || process.env.SKILL_SUGGEST_ROUTES || path.join(__dirname, 'skill-routes.json');
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); // the hook accepts a byte-order mark too
  } catch (e) {
    console.error(`Cannot read ${file}: ${e.message}`);
    if (e.code === 'ENOENT') console.error('Copy skill-routes.example.json to skill-routes.json first.');
    process.exit(1);
  }
  const { errors, skills } = checkConfig(cfg);
  errors.forEach((m) => console.error(`error: ${m}`));
  if (errors.length) process.exit(1);
  const missing = missingSkills(skills, skillRoots());
  missing.forEach((s) => console.warn(`warning: skill "${s}" was not found in your skill folders (this is only a hint)`));
  console.log(`ok: ${cfg.routes.length} routes, ${skills.size} skills${missing.length ? `, ${missing.length} not found` : ''}`);
}

if (require.main === module) main();
module.exports = { checkConfig, skillRoots, missingSkills, indexPluginSkills };
