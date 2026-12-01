const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { jsonl, taskCreate, taskUpdate, todoWrite } = require('./fixtures');

let core;
test.before(async () => { core = await import('../core/transcript.mjs'); });

async function tempFile(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-plan-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'chat.jsonl');
}

function follow(file, chunkSize) {
  return core.createTranscript({
    size: async () => (await fs.stat(file)).size,
    read: async (offset, length) => {
      const handle = await fs.open(file, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
  }, chunkSize);
}

const statuses = plan => plan.map(step => step.status);

test('reads only new bytes, including a line split across writes', async t => {
  const file = await tempFile(t);
  const transcript = follow(file);
  await fs.writeFile(file, jsonl([todoWrite([['A', 'pending'], ['B', 'pending']])]));
  assert.deepEqual(await transcript.read(), []);

  const update = jsonl([todoWrite([['A', 'in_progress'], ['B', 'pending']])]);
  await fs.appendFile(file, update.slice(0, 40));
  assert.deepEqual(await transcript.read(), []);
  await fs.appendFile(file, update.slice(40));
  assert.deepEqual(statuses(await transcript.read()), ['in_progress', 'pending']);
});

test('a multi-byte character split across chunks is decoded whole', async t => {
  const file = await tempFile(t);
  await fs.writeFile(file, jsonl([taskCreate('1', 'Café'), taskCreate('2', 'Grün'), taskUpdate('1', { status: 'in_progress' })]));
  const titles = (await follow(file, 7).read()).map(step => step.title);
  assert.deepEqual(titles, ['Café', 'Grün']);
});

test('a file that shrinks is read again from the start', async t => {
  const file = await tempFile(t);
  const transcript = follow(file);
  await fs.writeFile(file, jsonl([todoWrite([['A', 'in_progress'], ['B', 'pending']])]));
  assert.equal((await transcript.read()).length, 2);
  await fs.writeFile(file, jsonl([taskCreate('1', 'X')]));
  assert.deepEqual(await transcript.read(), []);
});

test('concurrent reads and live entries do not double-apply', async t => {
  const file = await tempFile(t);
  const transcript = follow(file);
  const entries = [taskCreate('1', 'A'), taskCreate('2', 'B'), taskUpdate('1', { status: 'in_progress' })];
  await fs.writeFile(file, jsonl(entries));
  const [first, second, live] = await Promise.all([transcript.read(), transcript.read(), transcript.apply(entries.flat())]);
  assert.equal(first.length, 2);
  assert.deepEqual(second, first);
  assert.deepEqual(live, first);
});
