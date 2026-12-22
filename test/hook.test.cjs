// Run: node --test test/hook.test.cjs   (pass the file: the directory form fails on Windows with Node 25)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { route, loadConfig, message } = require('../skill-suggest-hook.cjs');

const SCRIPT = path.join(__dirname, '..', 'skill-suggest-hook.cjs');
const EXAMPLE = path.join(__dirname, '..', 'skill-routes.example.json');

// A small invented table with made-up skill names, so the tests do not depend on anything installed.
const TABLE = {
  maxSkills: 3,
  minPromptChars: 12,
  routes: [
    { id: 'garden', priority: 2, why: 'plants', skills: ['water-plants', 'prune-roses'], patterns: ['\\b(rose|tulip)s?\\b'] },
    { id: 'kitchen', priority: 1, why: 'cooking', skills: ['bake-bread'], patterns: ['\\bsourdough\\b', '\\bproof(ing)? the dough\\b'] },
    { id: 'boats', priority: 2, why: 'sailing', skills: ['tie-knots', 'read-tides', 'trim-sails', 'check-weather'], patterns: ['\\bsail(ing|boat)?\\b'] },
  ],
};

// The hook keeps its state in a per-user folder: the uid is in the name on macOS and Linux.
const STATE_NAME = typeof process.getuid === 'function' ? `skill-suggest-hook-${process.getuid()}` : 'skill-suggest-hook';
const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
function mk(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
function tmpDir() { return mk('skill-suggest-hook-test-'); }
function writeRoutes(dir, table = TABLE) {
  const file = path.join(dir, 'routes.json');
  fs.writeFileSync(file, JSON.stringify(table));
  return file;
}
// The real script gets its own temp dir, so tests never touch real session state.
function hookEnv({ routes, tmp, debug }) {
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, SKILL_SUGGEST_ROUTES: routes || '' };
  delete env.SKILL_SUGGEST_DEBUG;
  if (debug) env.SKILL_SUGGEST_DEBUG = '1';
  return env;
}
function run(input, { routes, tmp, debug, preload } = {}) {
  const env = hookEnv({ routes, tmp, debug });
  const args = preload ? ['--require', preload, SCRIPT] : [SCRIPT];
  return spawnSync(process.execPath, args, { input: typeof input === 'string' ? input : JSON.stringify(input), env, encoding: 'utf8' });
}
const cfg = (() => { const d = tmpDir(); return loadConfig(writeRoutes(d)); })();
const names = (prompt, already) => route(prompt, cfg, already).map((p) => p.skill);

test('matches a prompt to the skills of the route', () => {
  assert.deepStrictEqual(names('my tulips are drooping again'), ['water-plants', 'prune-roses']);
  assert.deepStrictEqual(names('how long should I proof the dough for'), ['bake-bread']);
});

test('matching is case-insensitive', () => {
  assert.deepStrictEqual(names('TIME TO START THE SOURDOUGH'), ['bake-bread']);
});

test('no match returns nothing', () => {
  assert.deepStrictEqual(names('please rename this variable to something clearer'), []);
});

test('priority 1 comes before priority 2, whatever the order in the file', () => {
  assert.deepStrictEqual(names('sourdough and roses on the weekend'), ['bake-bread', 'water-plants', 'prune-roses']);
});

test('maxSkills caps the list', () => {
  assert.strictEqual(names('a sailboat trip and some sourdough').length, 3);
  assert.deepStrictEqual(names('a sailboat trip and some sourdough'), ['bake-bread', 'tie-knots', 'read-tides']);
});

test('a skill is not suggested twice in the same session', () => {
  const already = new Set(['bake-bread']);
  assert.deepStrictEqual(names('sourdough with roses please', already), ['water-plants', 'prune-roses']);
});

test('the same skill listed by two matching routes appears once', () => {
  const dup = { ...TABLE, routes: [TABLE.routes[1], { id: 'again', priority: 2, why: 'more cooking', skills: ['bake-bread'], patterns: ['\\bsourdough\\b'] }] };
  const c = loadConfig(writeRoutes(tmpDir(), dup));
  assert.deepStrictEqual(route('sourdough tonight', c).map((p) => p.skill), ['bake-bread']);
});

test('slash commands and short prompts are skipped', () => {
  assert.deepStrictEqual(names('/sourdough starter'), []);
  assert.deepStrictEqual(names('sourdough'), []); // 8 characters, under minPromptChars
  assert.deepStrictEqual(names(''), []);
  assert.deepStrictEqual(names(undefined), []);
});

test('the message names every skill with its reason', () => {
  const m = message([{ skill: 'a-skill', why: 'because' }, { skill: 'b-skill', why: 'also' }]);
  assert.match(m, /a-skill \(because\); b-skill \(also\)/);
  assert.match(m, /load each with the Skill tool/);
});

test('end to end: prints the hook JSON, then stays quiet for the same session', () => {
  const tmp = tmpDir();
  const routes = writeRoutes(tmp);
  const input = { session_id: 'session-one', prompt: 'is my sourdough starter ready to bake' };
  const first = run(input, { routes, tmp });
  assert.strictEqual(first.status, 0);
  const out = JSON.parse(first.stdout);
  assert.strictEqual(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(out.hookSpecificOutput.additionalContext, /bake-bread \(cooking\)/);
  const second = run(input, { routes, tmp });
  assert.strictEqual(second.status, 0);
  assert.strictEqual(second.stdout, '');
  const other = run({ ...input, session_id: 'session-two' }, { routes, tmp });
  assert.match(other.stdout, /bake-bread/);
});

test('bad JSON on stdin exits 0 with no output', () => {
  const tmp = tmpDir();
  for (const bad of ['', 'not json', '{"prompt":', '[1,2,3]', 'null']) {
    const r = run(bad, { routes: writeRoutes(tmp), tmp });
    assert.strictEqual(r.status, 0, `status for ${JSON.stringify(bad)}`);
    assert.strictEqual(r.stdout, '');
    assert.strictEqual(r.stderr, '');
  }
});

test('a missing or broken routes file exits 0 with no output', () => {
  const tmp = tmpDir();
  const input = { session_id: 's', prompt: 'is my sourdough starter ready to bake' };
  const missing = run(input, { routes: path.join(tmp, 'nope.json'), tmp });
  assert.strictEqual(missing.status, 0);
  assert.strictEqual(missing.stdout, '');
  const broken = path.join(tmp, 'broken.json');
  fs.writeFileSync(broken, '{ this is not json');
  const r = run(input, { routes: broken, tmp });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});

test('SKILL_SUGGEST_ROUTES points the hook at another routes file', () => {
  const tmp = tmpDir();
  const other = writeRoutes(tmp, { maxSkills: 1, minPromptChars: 5, routes: [{ id: 'x', priority: 1, why: 'custom', skills: ['custom-skill'], patterns: ['\\bwidget\\b'] }] });
  const r = run({ session_id: 'env', prompt: 'fix the widget please' }, { routes: other, tmp });
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /custom-skill \(custom\)/);
});

test('JSON "\\b" is a backspace and never matches; "\\\\b" is a word boundary', () => {
  const broken = JSON.parse('{"p":"\\b(abc)\\b"}').p; // what a single backslash-b in a JSON file becomes
  assert.ok(broken.includes('\u0008'));
  assert.strictEqual(new RegExp(broken, 'i').test('say abc now'), false);
  const good = JSON.parse('{"p":"\\\\b(abc)\\\\b"}').p;
  assert.strictEqual(new RegExp(good, 'i').test('say abc now'), true);
});

test('the debug log is written only when SKILL_SUGGEST_DEBUG=1', () => {
  const tmp = tmpDir();
  const routes = writeRoutes(tmp);
  const input = { session_id: 'dbg', prompt: 'is my sourdough starter ready to bake' };
  const log = path.join(tmp, STATE_NAME, 'debug.log');
  run(input, { routes, tmp });
  assert.strictEqual(fs.existsSync(log), false);
  run({ ...input, session_id: 'dbg2' }, { routes, tmp, debug: true });
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines[0].event, 'routed');
  assert.deepStrictEqual(lines[0].picks, ['bake-bread']);
});

test('session state older than 7 days is pruned', () => {
  const tmp = tmpDir();
  const routes = writeRoutes(tmp);
  const dir = path.join(tmp, STATE_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, 'old-session.json');
  fs.writeFileSync(old, '["x"]');
  const eightDays = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(old, eightDays, eightDays);
  run({ session_id: 'fresh', prompt: 'is my sourdough starter ready to bake' }, { routes, tmp });
  assert.strictEqual(fs.existsSync(old), false);
  assert.strictEqual(fs.existsSync(path.join(dir, 'fresh.json')), true);
});

test('the example routes file loads and routes invented prompts', () => {
  const ex = loadConfig(EXAMPLE);
  const pick = (p) => route(p, ex).map((x) => x.skill);
  assert.ok(pick('the nightly build keeps failing since the last change').includes('superpowers:systematic-debugging'));
  assert.ok(pick('please turn this report into a pdf with a table of contents').includes('pdf'));
  assert.deepStrictEqual(pick('what is the capital of a small island country'), []);
});

test('a state folder that is a symlink is refused: nothing is written through it, the suggestion still prints', (t) => {
  const tmp = tmpDir();
  const elsewhere = path.join(tmp, 'elsewhere');
  fs.mkdirSync(elsewhere);
  // A junction needs no special rights on Windows; other systems ignore the type.
  try { fs.symlinkSync(elsewhere, path.join(tmp, STATE_NAME), 'junction'); } catch { t.skip('cannot create symlinks here'); return; }
  const r = run({ session_id: 'sym', prompt: 'is my sourdough starter ready to bake' }, { routes: writeRoutes(tmp), tmp, debug: true });
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /bake-bread/);
  assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
});

test('a state folder that cannot be used never costs the suggestion', () => {
  const tmp = tmpDir();
  fs.writeFileSync(path.join(tmp, STATE_NAME), 'a file where the folder should be');
  const input = { session_id: 'blocked', prompt: 'is my sourdough starter ready to bake' };
  for (const debug of [false, true]) {
    const r = run(input, { routes: writeRoutes(tmp), tmp, debug });
    assert.strictEqual(r.status, 0);
    assert.match(r.stdout, /bake-bread/, `debug=${debug}`);
  }
});

// Runs code inside the hook's process before the hook, to reproduce another session's timing every time.
function preload(tmp, code) {
  const file = path.join(tmp, 'preload.cjs');
  fs.writeFileSync(file, `const fs = require('node:fs'); const path = require('node:path');\n${code}`);
  return file;
}

test('a file that vanishes during cleanup does not cost the suggestion', () => {
  const tmp = tmpDir();
  fs.mkdirSync(path.join(tmp, STATE_NAME));
  fs.writeFileSync(path.join(tmp, STATE_NAME, 'ghost.tmp'), '');
  // Listed by readdir, gone by lstat: another session renamed its temp file in between.
  const gone = preload(tmp, `const real = fs.lstatSync;
fs.lstatSync = (p, ...rest) => { if (String(p).endsWith('ghost.tmp')) fs.rmSync(p, { force: true }); return real(p, ...rest); };`);
  const r = run({ session_id: 'race', prompt: 'is my sourdough starter ready to bake' }, { routes: writeRoutes(tmp), tmp, preload: gone });
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /bake-bread/);
});

test('a temp file left by an earlier run with the same process id does not stop the save', () => {
  const tmp = tmpDir();
  const dir = path.join(tmp, STATE_NAME);
  fs.mkdirSync(dir);
  const leftover = preload(tmp, `fs.writeFileSync(path.join(${JSON.stringify(dir)}, '.' + process.pid + '.tmp'), '');`);
  const r = run({ session_id: 'reused', prompt: 'is my sourdough starter ready to bake' }, { routes: writeRoutes(tmp), tmp, preload: leftover });
  assert.match(r.stdout, /bake-bread/);
  assert.strictEqual(fs.existsSync(path.join(dir, 'reused.json')), true);
});

test('only a command name is skipped, not a path', () => {
  assert.deepStrictEqual(names('/plugin:my-cmd sourdough starter'), []);
  assert.deepStrictEqual(names('/sourdough'), []);
  assert.deepStrictEqual(names('/Users/me/sourdough.txt will not open'), ['bake-bread']);
  assert.deepStrictEqual(names('/home/me/notes has my sourdough recipe'), ['bake-bread']);
});

const BREAD = { session_id: 'bread', prompt: 'is my sourdough starter ready to bake' };

test('a routes file that starts with a byte-order mark works', () => {
  const tmp = tmpDir();
  const routes = path.join(tmp, 'bom.json');
  fs.writeFileSync(routes, '\uFEFF' + JSON.stringify(TABLE));
  assert.match(run(BREAD, { routes, tmp }).stdout, /bake-bread/);
});

test('a bad route is dropped on its own and named in the debug log', () => {
  const tmp = tmpDir();
  const good = TABLE.routes[1];
  const bad = [
    null,
    { ...good, id: 'bad-regex', patterns: ['(unclosed'] },
    { ...good, id: 'no-skills', skills: undefined },
    { ...good, id: 'text-skills', skills: 'bake-bread' },
    { ...good, id: 'number-pattern', patterns: [5] },
  ];
  const routes = writeRoutes(tmp, { ...TABLE, routes: [...bad, good] });
  const r = run(BREAD, { routes, tmp, debug: true });
  assert.match(r.stdout, /bake-bread \(cooking\)/);
  const log = fs.readFileSync(path.join(tmp, STATE_NAME, 'debug.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const dropped = log.filter((e) => e.event === 'route-dropped');
  assert.deepStrictEqual(dropped.map((e) => e.route), [1, 2, 3, 4, 5]);
  assert.strictEqual(dropped[1].id, 'bad-regex');
});

test('a route without a valid priority or why still suggests, as priority 2', () => {
  const [kitchen, garden] = [TABLE.routes[1], TABLE.routes[0]];
  const table = { ...TABLE, routes: [{ ...kitchen, priority: 'high', why: undefined }, { ...garden, priority: 1 }] };
  const picks = route('sourdough and roses on the weekend', loadConfig(writeRoutes(tmpDir(), table)));
  assert.deepStrictEqual(picks.map((p) => p.skill), ['water-plants', 'prune-roses', 'bake-bread']);
  assert.strictEqual(picks[2].why, 'matched your routes file');
});

test('missing or invalid limits fall back to 4 skills and 15 characters', () => {
  for (const limits of [{}, { maxSkills: 0, minPromptChars: -1 }, { maxSkills: '9', minPromptChars: 'x' }]) {
    const c = loadConfig(writeRoutes(tmpDir(), { routes: TABLE.routes, ...limits }));
    assert.strictEqual(route('a sailboat trip and some sourdough', c).length, 4, JSON.stringify(limits));
    assert.deepStrictEqual(route('sourdough now', c), [], JSON.stringify(limits)); // 13 characters
    assert.strictEqual(route('sourdough today', c).length, 1, JSON.stringify(limits)); // 15
  }
});

test('a save that fails removes its temp file, and old state is still pruned', () => {
  const tmp = tmpDir();
  const dir = path.join(tmp, STATE_NAME);
  fs.mkdirSync(path.join(dir, 'stuck.json'), { recursive: true }); // a folder here makes the rename fail
  const old = path.join(dir, 'old-session.json');
  fs.writeFileSync(old, '["x"]');
  const eightDays = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(old, eightDays, eightDays);
  const r = run({ session_id: 'stuck', prompt: 'is my sourdough starter ready to bake' }, { routes: writeRoutes(tmp), tmp });
  assert.match(r.stdout, /bake-bread/);
  assert.deepStrictEqual(fs.readdirSync(dir), ['stuck.json']);
});

test('a closed stdout still exits 0', async () => {
  const tmp = tmpDir();
  const child = spawn(process.execPath, [SCRIPT], { env: hookEnv({ routes: writeRoutes(tmp), tmp }) });
  const exit = new Promise((resolve) => child.on('exit', resolve));
  // Close the read end before the hook has any input, so its write is certain to fail.
  await new Promise((resolve) => { child.stdout.on('close', resolve); child.stdout.destroy(); });
  child.stdin.end(JSON.stringify({ session_id: 'closed', prompt: 'is my sourdough starter ready to bake' }));
  assert.strictEqual(await exit, 0);
});
