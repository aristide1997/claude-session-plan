import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookFailure, Register, ToolCallResult } from 'claude-code'

import { stepState, taskTools } from '../core/plan.mjs'
import { disableTaskToolsForProject, enableTaskToolsForProject, enablesTaskTools, localSettingsFile, type ProjectIO } from '../core/settings.mjs'
import { createTranscript, type Transcript } from '../core/transcript.mjs'
import type { View } from '../types'

const PANE = 'session-plan'
const TITLE = 'Session plan'
const MAX_READ = 4 << 20

const view = atom({ plugin: 'session-plan', key: 'view' } as const, { plan: [], toolsOff: false } as View, {
  shape: 'view-2',
})

let followed: { path: string; transcript: Transcript } | undefined
let project = ''

function projectIO($: EngineInterface): ProjectIO {
  return {
    run: (argv, cwd) => $.process.run(argv, { cwd }),
    read: async path => ((await $.fs.exists(path)) ? ((await $.fs.read(path)) as string) : undefined),
    exists: path => $.fs.exists(path),
    write: (path, text) => $.fs.write(path, text),
  }
}

async function enabledHere($: EngineInterface) {
  return enablesTaskTools(await projectIO($).read(localSettingsFile(project)))
}

function tableCell(text: string) {
  return text.replace(/\s+/g, ' ').replace(/[\\|]/g, '\\$&').trim() || '—'
}

function planTable(plan: View['plan']) {
  const rows = plan.map((step, index) => {
    const { kind, label } = stepState(step)
    const status = kind === 'working' ? '**' + label + '**' : label
    return '| ' + (index + 1) + ' | ' + tableCell(step.title) + ' | ' + tableCell(step.summary) + ' | ' + status + ' |'
  })
  return ['| # | Step | What it does | Status |', '|---|---|---|---|', ...rows].join('\n')
}

function transcriptOf($: EngineInterface, path: string) {
  if (!path) return createTranscript({ size: async () => 0, read: async () => new Uint8Array(0) })
  return createTranscript({
    size: async () => ((await $.fs.exists(path)) ? (await $.fs.stat(path)).size : 0),
    read: async (offset, length) => {
      const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length })
      return Uint8Array.from(atob(base64), char => char.charCodeAt(0))
    },
  }, MAX_READ)
}

// Follows the transcript the session writes now; a /clear moves the session to a new one.
async function follow($: EngineInterface) {
  const { transcriptPath } = await $.session.info()
  if (followed?.path !== transcriptPath) followed = { path: transcriptPath, transcript: transcriptOf($, transcriptPath) }
  const plan = await followed.transcript.read()
  await update($, view, current => ({ ...current, plan, error: undefined }))
  return followed.transcript
}

async function markStale($: EngineInterface, failure: HookFailure | undefined) {
  await update($, view, current => ({ ...current, error: 'The plan may be out of date: ' + (failure?.message ?? failure?.kind) }))
}

async function recordCall($: EngineInterface, e: Record<string, unknown>, ran: ToolCallResult) {
  if (!followed || e.agentId !== undefined || typeof e.tool_use_id !== 'string' || 'deny' in ran) return ran
  const { tool: name, tool_use_id, agentId, consent, requestMeta, ...input } = e
  const transcript = await follow($)
  const plan = await transcript.apply([
    { message: { content: [{ type: 'tool_use', id: tool_use_id, name, input }] } },
    { message: { content: [{ type: 'tool_result', tool_use_id, content: ran.text ?? '', is_error: ran.isError }] }, toolUseResult: ran.result },
  ])
  await update($, view, current => ({ ...current, plan, error: undefined }))
  return ran
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'todo', description: 'Open or close the session plan pane' })
    project = e.cwd
    const toolsOff = !(await $.tool.list()).some(tool => taskTools.has(tool.name))
    await update($, view, current => ({ ...current, toolsOff }))
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) await follow($)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') await update($, view, current => ({ ...current, plan: [] }))
    return next(e)
  })

  on('command.run', { command: 'todo' }, async $ => {
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
      await $.ui.close({ id: PANE })
      return { text: 'Session plan closed.', isTextDisplayOnly: true }
    }
    await follow($)
    const here = await enabledHere($)
    await update($, view, current => ({ ...current, enabledHere: here }))
    const opened = await $.ui.open({ id: PANE, title: TITLE })
    const text = opened.isPlaced ? 'Session plan opened.' : 'Session plan is open but not shown: ' + opened.reason
    return { text, isTextDisplayOnly: true }
  })

  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => recordCall($, e, await next(e)))
    .catch(async ($, e, next) => { await markStale($, next.error); return next(e) })
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => recordCall($, e, await next(e)))
    .catch(async ($, e, next) => { await markStale($, next.error); return next(e) })
  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => recordCall($, e, await next(e)))
    .catch(async ($, e, next) => { await markStale($, next.error); return next(e) })
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => recordCall($, e, await next(e)))
    .catch(async ($, e, next) => { await markStale($, next.error); return next(e) })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress, Button, Markdown } = $.ui.resolve(e)
    const current = await read($, view)

    async function change(failure: string, work: () => Promise<View['notice']>) {
      try {
        const notice = await work()
        await update($, view, now => ({ ...now, notice, error: undefined }))
      } catch (error) {
        await update($, view, now => ({ ...now, notice: undefined, error: failure + (error instanceof Error ? error.message : String(error)) }))
      }
    }
    const enable = () => change('Could not enable task tools: ', async () => {
      await enableTaskToolsForProject(project, projectIO($))
      await update($, view, now => ({ ...now, enabledHere: true }))
      return 'Enabled for this project. New Claude chats here will have task tools.'
    })
    const disable = () => change('Could not turn off task tools: ', async () => {
      await disableTaskToolsForProject(project, projectIO($))
      await update($, view, now => ({ ...now, enabledHere: false }))
      return 'Turned off for this project. Claude goes back to its default here.'
    })
    const messages = (
      <Box flexDirection="column">
        {current.notice ? <Text color="success">{current.notice}</Text> : undefined}
        {current.error ? <Text color="error">{current.error}</Text> : undefined}
      </Box>
    )

    if (current.toolsOff) {
      return (
        <Box flexDirection="column" gap={1}>
          <Text>Claude's task tools are off for this model, so this chat has no plan to show.</Text>
          {current.enabledHere ? undefined : <Button key="enable" onPress={enable}>Enable for this project</Button>}
          {messages}
        </Box>
      )
    }

    const done = current.plan.filter(step => step.status === 'completed').length
    return (
      <Box flexDirection="column" gap={1}>
        {current.plan.length
          ? <>
              <Progress label="Plan progress" value={done} max={current.plan.length} valueText={done + '/' + current.plan.length + ' done'} />
              <Markdown text={planTable(current.plan)} />
            </>
          : <Text dimColor>No plan in this chat yet.</Text>}
        {messages}
        {current.enabledHere ? <Button key="disable" onPress={disable}>Turn off for this project</Button> : undefined}
      </Box>
    )
  })
}
