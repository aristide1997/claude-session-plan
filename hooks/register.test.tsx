import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-plan',
  component: 'Pane',
  requestId: 'session-plan',
  props: {
    title: 'Session plan',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const START = { cwd: '/work/app', surface: 'vscode', isInteractive: true } as const
const surfaces = ['terminal', 'desktop', 'vscode'] as const
type Status = 'pending' | 'in_progress' | 'completed'
const todos = (...items: [string, Status][]) =>
  items.map(([content, status]) => ({ content, status, activeForm: 'Working on ' + content }))

type Options = {
  tools?: string[]
  files?: Record<string, string>
  dirs?: string[]
  git?: Record<string, { exitCode: number; stdout?: string }>
  subagentCalls?: unknown[]
  onWrite?: (path: string) => void
}

function engine(on: any, { tools = ['TodoWrite', 'TaskCreate', 'TaskUpdate'], files = {}, dirs = [], git = {}, subagentCalls = [], onWrite }: Options = {}) {
  const written: Record<string, string> = {}
  const session = { transcriptPath: '/home/.claude/projects/app/one.jsonl' }
  const panes: { id: string }[] = []
  let nextTask = 0
  const bytes = (path: string) => new TextEncoder().encode(files[path] ?? '')

  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: unknown, e: any) => ({ sessionId: e.sessionId }))
  on('session.info', () => ({ value: { ...session } }))
  on('command.register', () => ({ value: { command: 'todo' } }))
  on('tool.list', () => ({ value: tools.map(name => ({ name })) }))
  on('ui.panes', () => ({ value: [...panes] }))
  on('ui.open', (_: unknown, e: any) => {
    panes.push({ id: e.id })
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_: unknown, e: any) => {
    panes.splice(panes.findIndex(pane => pane.id === e.id), 1)
    return { value: undefined }
  })
  on('process.run', (_: unknown, e: any) => ({ value: { stdout: '', stderr: '', ...(git[e.argv[1]] ?? { exitCode: 2, stderr: 'unexpected' }) } }))
  on('fs.exists', (_: unknown, e: any) => ({ value: e.path in files || dirs.includes(e.path) }))
  on('fs.stat', (_: unknown, e: any) => {
    if (!(e.path in files)) throw new Error('ENOENT: no such file ' + e.path)
    return { value: { size: bytes(e.path).length } }
  })
  on('fs.read', (_: unknown, e: any) => {
    if (e.as !== 'bytes') return { value: files[e.path] }
    return { value: { base64: btoa(String.fromCharCode(...bytes(e.path).slice(e.offset, e.offset + e.length))) } }
  })
  on('fs.write', (_: unknown, e: any) => {
    written[e.path] = e.text
    onWrite?.(e.path)
    return { value: undefined }
  })
  on('tool.call', (_: unknown, e: any) => {
    if (e.tool === 'TaskCreate') {
      const id = String(++nextTask)
      return { result: { task: { id, subject: e.subject } }, text: 'Task #' + id + ' created successfully: ' + e.subject }
    }
    if (e.tool === 'TaskUpdate') return { result: { success: true }, text: 'Updated task #' + e.taskId }
    if (e.tool === 'Agent') return { result: { status: 'completed', taskCalls: subagentCalls }, text: 'done' }
    return { result: { newTodos: e.todos }, text: 'Todos have been modified successfully.' }
  })
  return { written, files, session }
}

async function openPane($: any) {
  return $.command.run({ command: 'todo', name: 'todo', args: '' })
}

async function texts($: any, surface: (typeof surfaces)[number] = 'vscode') {
  const ui = await $.ui.mount({ ...PANE, surface })
  const found: string[] = []
  for (const type of ['Progress', 'Markdown', 'Text', 'Button']) {
    for (const node of await ui.findAll({ type })) found.push(node.text)
  }
  await ui.unmount()
  return found.join('\n')
}

const line = (entry: unknown) => JSON.stringify(entry) + '\n'

test('live TodoWrite calls show as a plan once the pane is open, on every surface', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await openPane($)
  await $.tool.call({ tool: 'TodoWrite', tool_use_id: 'u1', todos: todos(['North', 'pending'], ['South', 'pending'], ['East', 'pending']) })
  await $.tool.call({ tool: 'TodoWrite', tool_use_id: 'u2', todos: todos(['North', 'completed'], ['South', 'in_progress'], ['East', 'pending']) })

  for (const surface of surfaces) {
    const shown = await texts($, surface)
    expect(shown).toContain('1/3 done')
    expect(shown).toContain('| 1 | North | Working on North | Done |')
    expect(shown).toContain('| 2 | South | Working on South | **Working** |')
  }
})

test('/todo works in a new chat whose transcript does not exist yet', async ($, on) => {
  engine(on)
  await $.session.start(START)
  expect((await openPane($)).text).toBe('Session plan opened.')
  expect(await texts($)).toContain('No plan in this chat yet.')
})

test('live TaskCreate and TaskUpdate calls build the plan', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await openPane($)
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c1', subject: 'Alpha', description: 'First part' })
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c2', subject: 'Beta', description: 'Beta details' })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 'c3', taskId: '1', status: 'in_progress' })

  const shown = await texts($)
  expect(shown).toContain('0/2 done')
  expect(shown).toContain('| 1 | Alpha | First part | **Working** |')
  expect(shown).toContain('| 2 | Beta | Beta details | Queued |')
})

test('a subagent\'s task calls count through the Agent result, not its own calls', async ($, on) => {
  engine(on, { subagentCalls: [{ name: 'TaskUpdate', input: { taskId: '1', status: 'completed' }, result: 'Updated task #1' }] })
  await $.session.start(START)
  await openPane($)
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c1', subject: 'Alpha', description: 'Alpha details' })
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c2', subject: 'Beta', description: 'Beta details' })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 'c3', taskId: '2', status: 'in_progress' })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 's1', taskId: '2', status: 'completed', agentId: 'a1' })
  expect(await texts($)).toContain('0/2 done')

  await $.tool.call({ tool: 'Agent', tool_use_id: 'g1', prompt: 'finish Alpha', description: 'finish', subagent_type: 'general-purpose' })
  expect(await texts($)).toContain('1/2 done')
})

test('opening the pane rebuilds the plan from the chat\'s transcript', async ($, on) => {
  const { files, session } = engine(on)
  files[session.transcriptPath] = [
    { type: 'ai-title', aiTitle: 'Colours' },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'TaskCreate', input: { subject: 'Red' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Task #1 created successfully: Red' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'TaskCreate', input: { subject: 'Grün' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'Task #2 created successfully: Grün' }] }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't3', name: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: 'Updated task #1' }] } },
  ].map(line).join('')
  await $.session.start(START)
  expect(await texts($)).toContain('No plan in this chat yet.')

  await openPane($)
  expect(await texts($)).toContain('| 1 | Red | — | **Working** |\n| 2 | Grün | — | Queued |')

  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 't3', taskId: '1', status: 'completed' })
  expect(await texts($)).toContain('| 1 | Red | — | **Working** |')
})

test('after /clear the pane empties and then follows the new conversation', async ($, on) => {
  const { session } = engine(on)
  await $.session.start(START)
  await openPane($)
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c1', subject: 'Old A', description: 'Old A details' })
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c2', subject: 'Old B', description: 'Old B details' })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 'c3', taskId: '1', status: 'in_progress' })
  expect(await texts($)).toContain('| 1 | Old A |')

  await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })
  session.transcriptPath = '/home/.claude/projects/app/two.jsonl'
  expect(await texts($)).toContain('No plan in this chat yet.')

  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'n1', subject: 'New X', description: 'New X details' })
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'n2', subject: 'New Y', description: 'New Y details' })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 'n3', taskId: '3', status: 'in_progress' })
  const shown = await texts($)
  expect(shown).toContain('| 1 | New X |')
  expect(shown).toContain('| 2 | New Y |')
  expect(shown).not.toContain('Old')
})

test('a step waiting on others says which rows, and table text is escaped', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await openPane($)
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c1', subject: 'Build', description: 'Compile\nand link' })
  await $.tool.call({ tool: 'TaskCreate', tool_use_id: 'c2', subject: 'Ship | deploy', description: 'Push it' })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 'c3', taskId: '2', addBlockedBy: ['1'] })
  await $.tool.call({ tool: 'TaskUpdate', tool_use_id: 'c4', taskId: '1', status: 'in_progress' })

  const shown = await texts($)
  expect(shown).toContain('| 1 | Build | Compile and link | **Working** |')
  expect(shown).toContain('| 2 | Ship \\| deploy | Push it | After #1 |')
})

test('when this project\'s local settings turn the tools on, the pane can turn them off', async ($, on) => {
  const file = '/work/app/.claude/settings.local.json'
  const { written } = engine(on, { files: { [file]: JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', OTHER: 'x' } }) } })
  await $.session.start(START)
  await openPane($)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'disable' })
  await ui.unmount()
  expect(JSON.parse(written[file] ?? '{}')).toEqual({ env: { OTHER: 'x' } })
  const shown = await texts($)
  expect(shown).toContain('Turned off for this project.')
  expect(shown).not.toContain('Turn off for this project')
})

test('the turn-off button stays hidden when the tools come from elsewhere', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await openPane($)
  expect(await texts($)).not.toContain('Turn off for this project')
})

test('with task tools off, Enable turns them on for this project only and keeps the rest of the file', async ($, on) => {
  const file = '/work/app/.claude/settings.local.json'
  const { written } = engine(on, { tools: ['Bash', 'Read'], files: { [file]: JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }) } })
  await $.session.start(START)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /task tools are off/ })).toBeDefined()
  await ui.press({ key: 'enable' })
  await ui.unmount()
  expect(JSON.parse(written[file] ?? '{}')).toEqual({ permissions: { allow: ['Bash(ls)'] }, env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } })
  expect(Object.keys(written)).toEqual([file])
  expect(await texts($)).toContain('Enabled for this project.')
})

test('in a git repo that would track the file, it is added to the local exclude list first', async ($, on) => {
  const exclude = '/work/app/.git/info/exclude'
  let ignored = false
  const { written } = engine(on, {
    tools: ['Bash'],
    files: { [exclude]: '# local ignores' },
    dirs: ['/work/app/.git'],
    git: {
      'ls-files': { exitCode: 1 },
      get 'check-ignore'() { return { exitCode: ignored ? 0 : 1 } },
      'rev-parse': { exitCode: 0, stdout: '.git/info/exclude\n\n' },
    },
    onWrite: path => { ignored ||= path === exclude },
  })
  await $.session.start(START)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'enable' })
  await ui.unmount()
  expect(written[exclude]).toBe('# local ignores\n/.claude/settings.local.json\n')
  expect(Object.keys(written)).toContain('/work/app/.claude/settings.local.json')
})

test('a settings file that is not valid JSON is reported and nothing is written', async ($, on) => {
  const file = '/work/app/.claude/settings.local.json'
  const { written } = engine(on, { tools: ['Bash'], files: { [file]: '{ not json' } })
  await $.session.start(START)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'enable' })
  await ui.unmount()
  expect(written).toEqual({})
  expect(await texts($)).toContain('Could not enable task tools')
})
