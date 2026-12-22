// Run: node --test test/check.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkConfig, skillRoots, missingSkills, indexPluginSkills } = require('../check.cjs');

const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
function mk(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
const CHECK = path.join(__dirname, '..', 'check.cjs');
const EXAMPLE = path.join(__dirname, '..', 'skill-routes.example.json');

function addSkill(...parts) {
  fs.mkdirSync(path.join(...parts), { recursive: true });
  fs.writeFileSync(path.join(...parts, 'SKILL.md'), 'x');
}

const good = () => ({
  maxSkills: 3,
  minPromptChars: 10,
  routes: [{ id: 'one', priority: 1, why: 'a reason', skills: ['alpha'], patterns: ['\\bfoo\\b'] }],
});

test('a valid table has no errors and lists its skills', () => {
  const r = checkConfig(good());
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual([...r.skills], ['alpha']);
});

test('the shipped example is valid', () => {
  const r = checkConfig(JSON.parse(fs.readFileSync(EXAMPLE, 'utf8')));
  assert.deepStrictEqual(r.errors, []);
});

test('a regex that does not compile is an error', () => {
  const c = good();
  c.routes[0].patterns = ['(unclosed'];
  assert.match(checkConfig(c).errors.join('\n'), /does not compile/);
});

test('a JSON "\\b" (a backspace character) is caught', () => {
  const c = good();
  c.routes[0].patterns = [JSON.parse('"\\bfoo\\b"')];
  assert.match(checkConfig(c).errors.join('\n'), /backspace/);
});

test('missing or wrong fields are errors', () => {
  assert.match(checkConfig(null).errors[0], /JSON object/);
  assert.match(checkConfig({ ...good(), maxSkills: 0 }).errors.join('\n'), /maxSkills/);
  assert.match(checkConfig({ ...good(), minPromptChars: -1 }).errors.join('\n'), /minPromptChars/);
  assert.match(checkConfig({ ...good(), routes: [] }).errors.join('\n'), /routes/);
  const c = good();
  c.routes[0] = { id: '', priority: 'high', why: '', skills: [], patterns: [] };
  const msg = checkConfig(c).errors.join('\n');
  for (const word of ['id', 'priority', 'why', 'skills', 'patterns']) assert.match(msg, new RegExp(word));
});

test('skills are found in flat skill folders and in plugin skill folders', () => {
  const home = mk('skill-suggest-hook-home-');
  addSkill(home, 'skills', 'alpha');
  addSkill(home, 'project', 'skills', 'beta');
  addSkill(home, 'plugins', 'acme', 'skills', 'gamma');
  const roots = { flat: [path.join(home, 'skills'), path.join(home, 'project', 'skills')], plugins: path.join(home, 'plugins') };
  assert.deepStrictEqual([...indexPluginSkills(roots.plugins)], ['gamma']);
  const missing = missingSkills(new Set(['alpha', 'beta', 'acme:gamma', 'delta']), roots);
  assert.deepStrictEqual(missing, ['delta']);
});

test('the command exits 1 on errors, and 0 with only a warning for a missing skill', () => {
  const dir = mk('skill-suggest-hook-check-');
  const badFile = path.join(dir, 'bad.json');
  const c = good();
  c.routes[0].patterns = ['(unclosed'];
  fs.writeFileSync(badFile, JSON.stringify(c));
  const bad = spawnSync(process.execPath, [CHECK, badFile], { encoding: 'utf8' });
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /does not compile/);

  const okFile = path.join(dir, 'ok.json');
  const ok = good();
  ok.routes[0].skills = ['a-skill-that-surely-does-not-exist-anywhere'];
  fs.writeFileSync(okFile, JSON.stringify(ok));
  const warn = spawnSync(process.execPath, [CHECK, okFile], { encoding: 'utf8', env: { ...process.env, HOME: dir, USERPROFILE: dir }, cwd: dir });
  assert.strictEqual(warn.status, 0);
  assert.match(warn.stderr, /warning: skill "a-skill-that-surely-does-not-exist-anywhere"/);
  assert.match(warn.stdout, /^ok:/);
});

test('a missing routes file explains what to do', () => {
  const r = spawnSync(process.execPath, [CHECK, path.join(os.tmpdir(), 'no-such-routes-file.json')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Cannot read/);
});

test('a folder without SKILL.md is not a skill', () => {
  const home = mk('skill-suggest-hook-home-');
  fs.mkdirSync(path.join(home, 'skills', 'empty'), { recursive: true });
  fs.mkdirSync(path.join(home, 'plugins', 'acme', 'skills', 'hollow'), { recursive: true });
  const roots = { flat: [path.join(home, 'skills')], plugins: path.join(home, 'plugins') };
  assert.deepStrictEqual(missingSkills(new Set(['empty', 'acme:hollow']), roots), ['empty', 'acme:hollow']);
});

test('project skills are found from the current folder up to the repository root, no further', () => {
  const top = mk('skill-suggest-hook-repo-');
  const repo = path.join(top, 'repo');
  const cwd = path.join(repo, 'packages', 'app');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  addSkill(repo, '.claude', 'skills', 'at-root');
  addSkill(cwd, '.claude', 'skills', 'here');
  addSkill(top, '.claude', 'skills', 'outside');
  const roots = skillRoots(path.join(top, 'nobody'), cwd);
  assert.deepStrictEqual(missingSkills(new Set(['at-root', 'here', 'outside']), roots), ['outside']);
});

test('the command accepts a routes file that starts with a byte-order mark', () => {
  const file = path.join(mk('skill-suggest-hook-check-'), 'bom.json');
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(good()));
  const r = spawnSync(process.execPath, [CHECK, file], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
});
