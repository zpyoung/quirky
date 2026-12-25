import { expect, it } from 'vitest'
import { ChatCapabilities, type HarnessCapabilitySource } from './chat-capabilities'
import { toolSelection, toolsToHoldBack } from './tool-selection-host'

const PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find']
const tools = (names: readonly string[], owner: 'pi' | 'extension' = 'pi') =>
  names.map((name) => ({ name, owner }))

it.each([
  ['explore', 'folder', ['bash', 'edit', 'write']],
  ['edit', 'folder', ['bash']],
  ['verify', 'folder', ['edit', 'write', 'find']],
  ['review', 'folder', ['bash', 'edit', 'write']],
  // Only a git worktree has a diff to read.
  ['review', 'git-worktree', ['edit', 'write']],
  [null, 'folder', []]
] as const)('holds back what %s in a %s can do without', (task, kind, expected) => {
  expect(toolsToHoldBack({ task, pins: [] }, tools(PI_TOOLS), kind)).toEqual(expected)
})

it('keeps pinned tools and everything that isn’t one of Pi’s own', () => {
  const active = [
    ...tools(['read', 'bash', 'edit', 'grep', 'find', 'powershell']),
    ...tools(['write', 'jira_search'], 'extension')
  ]
  expect(toolsToHoldBack({ task: 'explore', pins: ['edit'] }, active, 'folder')).toEqual(['bash'])
})

it('holds back Quirky’s own code tools by task and keeps a pinned one', () => {
  const code = ['quirky_references', 'quirky_diagnostics']
  const hold = (task: 'explore' | 'verify' | 'edit', pins: string[] = []) =>
    toolsToHoldBack({ task, pins }, tools(['read', 'grep', 'find', ...code], 'extension'), 'folder')
  expect(hold('explore')).toEqual(['quirky_diagnostics'])
  expect(hold('verify')).toEqual(['quirky_references'])
  expect(hold('verify', ['quirky_references'])).toEqual([])
  expect(hold('edit')).toEqual([])
})

it('keeps what a change affects for every task, and the tracing of calls for all but checking', () => {
  const impact = ['quirky_change_impact', 'quirky_trace_flow']
  const hold = (task: 'explore' | 'verify' | 'edit' | 'review') =>
    toolsToHoldBack({ task, pins: [] }, tools(['read', 'grep', ...impact], 'extension'), 'folder')
  expect([...hold('explore'), ...hold('edit'), ...hold('review')]).toEqual([])
  expect(hold('verify')).toEqual(['quirky_trace_flow'])
})

it('holds back the report tool by task only where the extension calls it optional', () => {
  const hold = (optional: string[], pins: string[] = []) =>
    toolsToHoldBack(
      { task: 'explore', pins },
      tools(['read', 'grep', ...optional], 'extension'),
      'folder'
    )
  expect(hold(['present'])).toEqual(['present'])
  expect(hold(['present'], ['present'])).toEqual([])
})

it('keeps the shell where it is the only way to search', () => {
  const active = tools(['read', 'bash', 'edit', 'write'])
  expect(toolsToHoldBack({ task: 'explore', pins: [] }, active, 'folder')).toEqual([
    'edit',
    'write'
  ])
})

const PLUGIN_READ = {
  id: 'show',
  group: 'issues',
  name: 'show',
  description: 'Show one issue',
  inputSchema: { type: 'object' },
  access: 'read'
} as const

function ask(name: 'plan' | 'find', params: unknown, list: HarnessCapabilitySource['list']) {
  const plugins: HarnessCapabilitySource = {
    findable: async () => true,
    list,
    read: async () => ({ kind: 'refused', reason: 'not-granted' })
  }
  const chat = {
    host: 'local',
    workspace: 'folder:notes',
    session: 'chat-1',
    generation: 'process-1'
  }
  return toolSelection.requests[name]?.(params, {
    turnId: null,
    runBoundary: null,
    scope: chat,
    signal: new AbortController().signal,
    turnOf: async () => null,
    checks: null,
    knowledge: null,
    capabilities: new ChatCapabilities({ ...chat, workspaceKind: 'folder' }, { plugins }, () => {}),
    reported: () => [],
    remember: () => {},
    command: () => {},
    note: () => {},
    views: null,
    cards: 'on-request',
    toolStarted: async () => {}
  })
}
const find = (query: string) =>
  ask('find', { query, task: 'explore', heldBack: ['bash', 'edit', 'write'] }, async () => ({
    capabilities: [PLUGIN_READ],
    complete: true
  }))

it.each([
  ['delete a file', ['bash']],
  ['compile the project', ['bash']],
  ['rename a function', ['bash', 'edit']],
  ['write', ['write']]
])('brings back what fits %j and names the rest that is held back', async (query, restore) => {
  const rest = ['bash', 'edit', 'write'].filter((name) => !restore.includes(name))
  await expect(find(query)).resolves.toMatchObject({
    restore,
    others: rest.map((name) => ({ name }))
  })
})

it('finds a code tool that is held back', async () => {
  await expect(
    ask(
      'find',
      { query: 'who are the callers', task: 'verify', heldBack: ['quirky_references', 'edit'] },
      async () => ({ capabilities: [], complete: true })
    )
  ).resolves.toMatchObject({ restore: ['quirky_references'], others: [{ name: 'edit' }] })
  await expect(
    ask(
      'find',
      { query: 'follow this ipc channel', task: 'verify', heldBack: ['quirky_trace_flow', 'edit'] },
      async () => ({ capabilities: [], complete: true })
    )
  ).resolves.toMatchObject({ restore: ['quirky_trace_flow'], others: [{ name: 'edit' }] })
})

it('names everything there is when no word fits', async () => {
  await expect(find('reproduce the crash')).resolves.toMatchObject({
    restore: [],
    capabilities: [],
    others: [
      { name: 'bash' },
      { name: 'edit' },
      { name: 'write' },
      { name: 'quirky__issues__show', description: 'Show one issue' }
    ]
  })
})

it('says when a pinned tool is missing because its plugin did not answer', async () => {
  const choice = { task: null, pins: ['quirky__issues__show'] }
  const plan = (list: HarnessCapabilitySource['list']) =>
    ask('plan', { choice, loaded: [], tools: [] }, list)

  await expect(
    plan(async () => {
      throw new Error('the worker did not start')
    })
  ).resolves.toMatchObject({ capabilities: [], complete: false })
  await expect(plan(async () => ({ capabilities: [], complete: true }))).resolves.toMatchObject({
    capabilities: [],
    complete: true
  })
})
