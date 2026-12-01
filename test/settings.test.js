const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

let core;
test.before(async () => { core = await import('../core/settings.mjs'); });

function fakeIO({ files = {}, dirs = [], git = {} } = {}) {
  const written = {};
  const ran = [];
  return {
    written,
    ran,
    run: async argv => {
      ran.push(argv[1]);
      const answers = git[argv[1]];
      const answer = Array.isArray(answers) ? answers.shift() : answers;
      return { stdout: '', stderr: '', ...(answer ?? { exitCode: 2, stderr: 'unexpected git ' + argv[1] }) };
    },
    read: async file => files[file],
    exists: async file => dirs.includes(file),
    write: async (file, text) => { written[file] = text; },
  };
}

test('withTaskTools adds the variable and keeps everything else', () => {
  assert.deepEqual(JSON.parse(core.withTaskTools(undefined)), { env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } });
  assert.deepEqual(JSON.parse(core.withTaskTools('{"model":"opus","env":{"A":"b"}}')),
    { model: 'opus', env: { A: 'b', CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } });
  assert.throws(() => core.withTaskTools('{ nope'));
  assert.throws(() => core.withTaskTools('[1]'), /not a JSON object/);
  assert.throws(() => core.withTaskTools('{"env":"x"}'), /"env" in .* is not a JSON object/);
});

test('withoutTaskTools removes only the variable, and an env block it empties', () => {
  assert.deepEqual(JSON.parse(core.withoutTaskTools('{"model":"opus","env":{"A":"b","CLAUDE_CODE_ENABLE_TODO_TOOLS":"1"}}')),
    { model: 'opus', env: { A: 'b' } });
  assert.deepEqual(JSON.parse(core.withoutTaskTools('{"model":"opus","env":{"CLAUDE_CODE_ENABLE_TODO_TOOLS":"1"}}')), { model: 'opus' });
  assert.throws(() => core.withoutTaskTools('{"env":[1]}'), /"env" in .* is not a JSON object/);
});

test('disable rewrites the project file only when it turns the tools on', async () => {
  const file = '/work/app/.claude/settings.local.json';
  const on = fakeIO({ files: { [file]: '{"env":{"CLAUDE_CODE_ENABLE_TODO_TOOLS":"1"}}' } });
  assert.equal(await core.disableTaskToolsForProject('/work/app', on), true);
  assert.deepEqual(on.written, { [file]: '{}\n' });

  const off = fakeIO({ files: { [file]: '{"env":{"OTHER":"1"}}' } });
  assert.equal(await core.disableTaskToolsForProject('/work/app', off), false);
  assert.equal(await core.disableTaskToolsForProject('/elsewhere', off), false);
  assert.deepEqual(off.written, {});
});

test('enablesTaskTools reads the env block', () => {
  assert.equal(core.enablesTaskTools(undefined), false);
  assert.equal(core.enablesTaskTools('{"env":{"CLAUDE_CODE_ENABLE_TODO_TOOLS":"1"}}'), true);
  assert.equal(core.enablesTaskTools('{"env":{"CLAUDE_CODE_ENABLE_TODO_TOOLS":"0"}}'), false);
});

test('outside a git repo only the settings file is written, and git is never run', async () => {
  const io = fakeIO();
  await core.enableTaskToolsForProject('/work/app', io);
  assert.deepEqual(Object.keys(io.written), ['/work/app/.claude/settings.local.json']);
  assert.deepEqual(io.ran, []);
});

test('an already ignored file leaves the exclude list alone', async () => {
  const io = fakeIO({ dirs: ['/work/.git'], git: { 'ls-files': { exitCode: 1 }, 'check-ignore': { exitCode: 0 } } });
  await core.enableTaskToolsForProject('/work/app', io);
  assert.deepEqual(Object.keys(io.written), ['/work/app/.claude/settings.local.json']);
});

test('a tracked settings file is refused and nothing is written', async () => {
  const io = fakeIO({ dirs: ['/work/app/.git'], git: { 'ls-files': { exitCode: 0 } } });
  await assert.rejects(core.enableTaskToolsForProject('/work/app', io), /is tracked by git/);
  assert.deepEqual(io.written, {});
});

test('the exclude line is anchored at the project prefix and verified', async () => {
  const io = fakeIO({
    files: { '/repo/.git/info/exclude': '*.tmp' },
    dirs: ['/repo/.git'],
    git: {
      'ls-files': { exitCode: 1 },
      'check-ignore': [{ exitCode: 1 }, { exitCode: 0 }],
      'rev-parse': { exitCode: 0, stdout: '/repo/.git/info/exclude\napps/web/\n' },
    },
  });
  await core.enableTaskToolsForProject('/repo/apps/web', io);
  assert.equal(io.written['/repo/.git/info/exclude'], '*.tmp\n/apps/web/.claude/settings.local.json\n');
  assert.ok(io.written['/repo/apps/web/.claude/settings.local.json']);
});

test('an exclude line git does not honour fails before the settings file is written', async () => {
  const io = fakeIO({
    dirs: ['/repo/.git'],
    git: { 'ls-files': { exitCode: 1 }, 'check-ignore': { exitCode: 1 }, 'rev-parse': { exitCode: 0, stdout: '.git/info/exclude\n\n' } },
  });
  await assert.rejects(core.enableTaskToolsForProject('/repo', io), /still does not ignore/);
  assert.deepEqual(Object.keys(io.written), ['/repo/.git/info/exclude']);
});

test('a git failure or invalid settings writes nothing', async () => {
  const failing = fakeIO({ dirs: ['/work/app/.git'], git: { 'ls-files': { exitCode: 1 }, 'check-ignore': { exitCode: 128, stderr: 'beyond a symbolic link' } } });
  await assert.rejects(core.enableTaskToolsForProject('/work/app', failing), /check-ignore failed: beyond a symbolic link/);
  assert.deepEqual(failing.written, {});

  const invalid = fakeIO({ files: { '/work/app/.claude/settings.local.json': '{ nope' } });
  await assert.rejects(core.enableTaskToolsForProject('/work/app', invalid));
  assert.deepEqual(invalid.written, {});
});

const isolatedGit = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function realIO() {
  return {
    run: (argv, cwd) => new Promise(resolve => execFile(argv[0], argv.slice(1), { cwd, env: isolatedGit },
      (error, stdout, stderr) => resolve({ exitCode: error ? error.code : 0, stdout, stderr }))),
    read: file => fs.readFile(file, 'utf8').catch(() => undefined),
    exists: file => fs.access(file).then(() => true, () => false),
    write: async (file, text) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); },
  };
}

async function realRepo(t) {
  const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'session-plan-git-')));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo, env: isolatedGit });
  return repo;
}

const gitOut = (args, cwd) => execFileSync('git', args, { cwd, env: isolatedGit, encoding: 'utf8' });

test('in a real git repo the settings file stays out of git, even under a folder name with glob characters', async t => {
  const repo = await realRepo(t);
  const project = path.join(repo, 'w [old]');
  await fs.mkdir(project);
  await core.enableTaskToolsForProject(project, realIO());
  assert.equal(await fs.readFile(path.join(repo, '.git/info/exclude'), 'utf8').then(text => text.split('\n').at(-2)),
    '/w \\[old]/.claude/settings.local.json');
  assert.equal(gitOut(['status', '--porcelain', '--untracked-files=all'], repo), '');
  assert.equal(JSON.parse(await fs.readFile(path.join(project, '.claude/settings.local.json'), 'utf8')).env.CLAUDE_CODE_ENABLE_TODO_TOOLS, '1');
});

test('in a real git repo a tracked settings file is refused', async t => {
  const repo = await realRepo(t);
  await fs.mkdir(path.join(repo, '.claude'));
  await fs.writeFile(path.join(repo, '.claude/settings.local.json'), '{}\n');
  gitOut(['add', '.claude/settings.local.json'], repo);
  await assert.rejects(core.enableTaskToolsForProject(repo, realIO()), /is tracked by git/);
  assert.equal(await fs.readFile(path.join(repo, '.claude/settings.local.json'), 'utf8'), '{}\n');
});
