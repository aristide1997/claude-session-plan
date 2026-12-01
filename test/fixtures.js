let next = 0;

function call(name, input) {
  const id = 'toolu_' + ++next;
  return {
    use: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
    result: (extra = {}) => ({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: extra.content ?? 'ok', is_error: extra.isError }] },
      toolUseResult: extra.toolUseResult,
    }),
  };
}

function todoWrite(todos) {
  const c = call('TodoWrite', { todos: todos.map(([content, status]) => ({ content, status, activeForm: 'Doing ' + content })) });
  return [c.use, c.result()];
}

function taskCreate(id, subject) {
  const c = call('TaskCreate', { subject, description: subject + ' details' });
  return [c.use, c.result({ toolUseResult: { task: { id } } })];
}

function taskUpdate(taskId, fields) {
  const c = call('TaskUpdate', { taskId, ...fields });
  return [c.use, c.result()];
}

const jsonl = entries => entries.flat(Infinity).map(entry => JSON.stringify(entry) + '\n').join('');

module.exports = { call, jsonl, taskCreate, taskUpdate, todoWrite };
