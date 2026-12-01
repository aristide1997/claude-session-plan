const test = require('node:test');
const assert = require('node:assert/strict');
const { call, taskCreate, taskUpdate, todoWrite } = require('./fixtures');

let createPlanReducer, stepState;
test.before(async () => ({ createPlanReducer, stepState } = await import('../core/plan.mjs')));

function planOf(entries) {
  const reducer = createPlanReducer();
  for (const entry of entries.flat()) reducer.apply(entry);
  return reducer.plan().map(step => [step.title, step.status, step.after]);
}

test('TodoWrite plan appears once a multi-step plan has a step in progress', () => {
  assert.deepEqual(planOf([todoWrite([['A', 'pending'], ['B', 'pending']])]), []);
  assert.deepEqual(planOf([
    todoWrite([['A', 'pending'], ['B', 'pending']]),
    todoWrite([['A', 'in_progress'], ['B', 'pending']]),
  ]), [['A', 'in_progress', []], ['B', 'pending', []]]);
});

test('a single-step TodoWrite list is not shown', () => {
  assert.deepEqual(planOf([todoWrite([['A', 'in_progress']])]), []);
});

test('a TodoWrite list with no overlap starts a new, not-yet-started plan', () => {
  assert.deepEqual(planOf([
    todoWrite([['A', 'in_progress'], ['B', 'pending']]),
    todoWrite([['X', 'pending'], ['Y', 'pending']]),
  ]), []);
});

test('TaskCreate and TaskUpdate build the plan, including deletion and blocking', () => {
  assert.deepEqual(planOf([
    taskCreate('1', 'Audit'),
    taskCreate('2', 'Replace'),
    taskCreate('3', 'Verify'),
    taskUpdate('3', { addBlockedBy: ['2'] }),
    taskUpdate('1', { status: 'in_progress' }),
    taskUpdate('1', { status: 'completed' }),
    taskUpdate('2', { status: 'deleted' }),
  ]), [['Audit', 'completed', []], ['Verify', 'pending', []]]);

  assert.deepEqual(planOf([
    taskCreate('1', 'Audit'),
    taskCreate('2', 'Replace'),
    taskUpdate('2', { addBlockedBy: ['1'] }),
    taskUpdate('1', { status: 'in_progress' }),
  ]), [['Audit', 'in_progress', []], ['Replace', 'pending', [1]]]);
});

test('a new TaskCreate after an all-done plan starts over', () => {
  assert.deepEqual(planOf([
    taskCreate('1', 'Old one'),
    taskCreate('2', 'Old two'),
    taskUpdate('1', { status: 'in_progress' }),
    taskUpdate('1', { status: 'completed' }),
    taskUpdate('2', { status: 'completed' }),
    taskCreate('3', 'New'),
  ]), []);
});

test('failed and sidechain tool calls are ignored', () => {
  const failed = call('TodoWrite', { todos: [{ content: 'X', status: 'in_progress' }, { content: 'Y', status: 'pending' }] });
  const sidechain = todoWrite([['S', 'in_progress'], ['T', 'pending']]).map(entry => ({ ...entry, isSidechain: true }));
  assert.deepEqual(planOf([failed.use, failed.result({ isError: true }), sidechain]), []);
});

test('TaskCreate falls back to the id in the result text', () => {
  const create = id => {
    const c = call('TaskCreate', { subject: 'Step ' + id });
    return [c.use, c.result({ content: 'Task #' + id + ' created successfully: Step ' + id })];
  };
  assert.deepEqual(planOf([create('7'), create('8'), taskUpdate('7', { status: 'in_progress' })]),
    [['Step 7', 'in_progress', []], ['Step 8', 'pending', []]]);
});

test('result text given as text blocks still yields the TaskCreate id', () => {
  const create = id => {
    const c = call('TaskCreate', { subject: 'Step ' + id });
    return [c.use, c.result({ content: [{ type: 'text', text: 'Task #' + id + ' created successfully: Step ' + id }] })];
  };
  assert.deepEqual(planOf([create('1'), create('2'), taskUpdate('2', { status: 'in_progress' })]),
    [['Step 1', 'pending', []], ['Step 2', 'in_progress', []]]);
});

test('a subagent\'s task calls reach the plan through the Agent result, once', () => {
  const agent = call('Agent', { prompt: 'finish step 1' });
  const result = agent.result({ toolUseResult: { status: 'completed', taskCalls: [
    { name: 'TaskUpdate', input: { taskId: '1', status: 'completed' }, result: 'Updated task #1 status' },
    { name: 'TaskCreate', input: { subject: 'Follow-up' }, result: 'Task #3 created successfully: Follow-up' },
  ] } });
  const entries = [taskCreate('1', 'A'), taskCreate('2', 'B'), taskUpdate('1', { status: 'in_progress' }), agent.use, result];
  assert.deepEqual(planOf(entries), [['A', 'completed', []], ['B', 'pending', []], ['Follow-up', 'pending', []]]);
  assert.deepEqual(planOf([...entries, result]), planOf(entries));
});

test('a waiting step names the unfinished steps it waits for by their row numbers', () => {
  const reducer = createPlanReducer();
  for (const entry of [
    taskCreate('10', 'Build'), taskCreate('11', 'Docs'), taskCreate('12', 'Ship'),
    taskUpdate('12', { addBlockedBy: ['10', '11'] }), taskUpdate('10', { status: 'in_progress' }),
  ].flat()) reducer.apply(entry);
  assert.deepEqual(reducer.plan().map(step => stepState(step).label), ['Working', 'Queued', 'After #1, #2']);

  for (const entry of taskUpdate('10', { status: 'completed' })) reducer.apply(entry);
  assert.deepEqual(reducer.plan().map(stepState), [
    { kind: 'done', label: 'Done' }, { kind: 'queued', label: 'Queued' }, { kind: 'waiting', label: 'After #2' },
  ]);
});
