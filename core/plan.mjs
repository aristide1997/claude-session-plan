export const taskTools = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite']);
const statuses = new Set(['pending', 'in_progress', 'completed']);
const labels = { pending: 'Queued', in_progress: 'Working', completed: 'Done' };

export function stepState(step) {
  if (step.after.length) return { kind: 'waiting', label: 'After ' + step.after.map(number => '#' + number).join(', ') };
  const label = labels[step.status] ?? 'Queued';
  return { kind: label.toLowerCase(), label };
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
}

export function createPlanReducer() {
  const calls = new Map();
  const seen = new Set();
  let plan = [];
  let started = false;

  function applyCall(name, input, result, text) {
    if (!input) return false;
    if (name === 'TodoWrite' && Array.isArray(input.todos)) {
      const previous = plan;
      plan = input.todos.filter(todo => typeof todo.content === 'string').map(todo => ({
        title: todo.content, status: todo.status,
        summary: todo.activeForm && todo.activeForm !== todo.content ? todo.activeForm : '',
      }));
      started = started && plan.some(step => previous.some(old => old.title === step.title));
    } else if (name === 'TaskCreate' && typeof input.subject === 'string') {
      const id = result?.task?.id ?? /^Task #(\S+) created successfully/.exec(text)?.[1];
      if (id == null) return false;
      if (plan.length && plan.every(step => step.status === 'completed')) {
        plan = [];
        started = false;
      }
      plan.push({ id: String(id), title: input.subject, summary: input.description || '', status: 'pending' });
    } else if (name === 'TaskUpdate') {
      const id = String(input.taskId);
      if (input.status === 'deleted') {
        plan = plan.filter(step => step.id !== id);
      } else {
        const step = plan.find(step => step.id === id);
        if (!step) return false;
        if (statuses.has(input.status)) step.status = input.status;
        if (typeof input.subject === 'string') step.title = input.subject;
        if (typeof input.description === 'string') step.summary = input.description;
        if (Array.isArray(input.addBlockedBy)) {
          step.dependencies = [...new Set([...(step.dependencies || []), ...input.addBlockedBy.map(String)])];
        }
      }
    } else {
      return false;
    }
    started = plan.length > 0 && (started || plan.length > 1 && plan.some(step => step.status === 'in_progress'));
    return true;
  }

  return {
    apply(entry) {
      if (entry.isSidechain || !Array.isArray(entry.message?.content)) return;
      for (const block of entry.message.content) {
        if (block.type === 'tool_use' && taskTools.has(block.name)) {
          calls.set(block.id, block);
          continue;
        }
        if (block.type !== 'tool_result' || block.is_error || seen.has(block.tool_use_id)) continue;
        const call = calls.get(block.tool_use_id);
        // A subagent's TaskCreate and TaskUpdate calls write this chat's list and reach it only through the Agent result.
        const subagentCalls = entry.toolUseResult?.taskCalls;
        if (call) {
          seen.add(block.tool_use_id);
          if (entry.toolUseResult?.success !== false) applyCall(call.name, call.input, entry.toolUseResult, resultText(block.content));
        } else if (Array.isArray(subagentCalls)) {
          seen.add(block.tool_use_id);
          for (const sub of subagentCalls) applyCall(sub?.name, sub?.input, undefined, typeof sub?.result === 'string' ? sub.result : '');
        }
      }
    },
    plan() {
      if (!started) return [];
      return plan.map(({ dependencies = [], ...step }) => ({
        ...step,
        after: step.status === 'pending'
          ? plan.flatMap((other, index) => dependencies.includes(other.id) && other.status !== 'completed' ? [index + 1] : [])
          : [],
      }));
    },
  };
}
