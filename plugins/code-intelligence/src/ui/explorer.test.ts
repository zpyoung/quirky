// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { listProjects } from '../explorer/explorer-indexes'
import { openContext } from '../explorer/review-context'
import { comparedCommits } from '../fixtures/compared-sources'
import { explorerCaller } from '../fixtures/explorer-caller'
import { cyclicWorkspace, TWIN_WORKSPACE } from '../fixtures/explorer-workspace'
import { LAUNCH_APP } from '../fixtures/failing-flows'
import { APP_WORKSPACE } from '../fixtures/flow-workspace'
import { PLUGIN_PANELS, pluginPanels } from '../fixtures/golden-edits'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import { LOOP_RUNS, LOOP_STEPS, loopBinding } from '../fixtures/interrupted-loop'
import { LOOP_RETRY, LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import { matchedWorkspace } from '../fixtures/matched-run'

type Input = Record<string, unknown>
type Slot = { slotId: string; projectKey: string; workspaceKey?: string; resourceId?: string }

const panel = vi.hoisted(() => ({
  slot: (_target: Slot) => {},
  capture: (): unknown => null,
  /** What the panel does every few seconds while it is open. */
  recheck: () => {},
  restore: (_saved: unknown) => {},
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  invoke: panel.invoke,
  onPanelShown: () => {},
  onPanelSlot: (handler: typeof panel.slot) => {
    panel.slot = handler
  },
  registerView: (_version: number, capture: () => unknown, restore: typeof panel.restore) => {
    panel.capture = capture
    panel.restore = restore
  }
}))

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!
const items = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
const nameOf = (node: Element | null) => node?.querySelector('.name')?.textContent
const names = () => items().map(nameOf)
const itemNamed = (name: string) => items().find((node) => nameOf(node) === name)!
const focused = () => nameOf(document.activeElement)
const feedback = () => find('#feedback').textContent
const calls = (command: string) => panel.invoke.mock.calls.filter(([name]) => name === command)
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(({ textContent }) => textContent === name)!

function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
  document.activeElement!.dispatchEvent(event)
}

const settled = () =>
  vi.waitFor(() => {
    expect(document.querySelector('[aria-busy]')).toBeNull()
  })

async function search(question: string) {
  find<HTMLInputElement>('#question').value = question
  find<HTMLFormElement>('#search').dispatchEvent(new Event('submit', { cancelable: true }))
  await settled()
}

async function loadPanel(saved?: unknown) {
  const html = readFileSync(join(import.meta.dirname, 'explorer.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  // The panel of an earlier test would go on asking about a document that is gone.
  const timer = vi.spyOn(globalThis, 'setInterval').mockImplementationOnce((handler) => {
    panel.recheck = handler
    return setTimeout(() => {}, 0)
  })
  await import('./explorer.js')
  timer.mockRestore()
  if (saved !== undefined) {
    panel.restore(saved)
  }
  await settled()
}

async function openPanelOver(
  workspace: Parameters<typeof explorerCaller>[0],
  kind?: Parameters<typeof explorerCaller>[1]
) {
  const caller = explorerCaller(workspace, kind)
  panel.invoke.mockImplementation(async (command, input) =>
    command === 'explorer.projects' ? listProjects(caller.context()) : caller.ask(command, input)
  )
  await loadPanel()
  return caller
}

/** The panel over the real commands, which read an index of these files. */
async function openPanel(files: Record<string, string>, { indexed = true } = {}) {
  const workspace = indexedWorkspace(files)
  const generationId = indexed ? await workspace.refresh() : null
  return { ...workspace, ...(await openPanelOver(workspace)), generationId }
}

beforeEach(() => {
  panel.invoke.mockReset()
})

it('goes from a search to the handler of a channel and back with the keyboard alone', async () => {
  await openPanel(APP_WORKSPACE)
  const question = find<HTMLInputElement>('#question')
  question.focus()
  await search('What relies on plugins:list?')
  expect(find<HTMLSelectElement>('#direction').value).toBe('used_by')
  expect(find('#resolved').textContent).toContain('plugins:list')
  expect(names()).toEqual(['src/main/ipc', 'plugins:list'])

  press('ArrowDown')
  expect(focused()).toBe('src/main/ipc')
  press('ArrowDown')
  press('ArrowRight')
  await settled()
  press('ArrowDown')
  expect(focused()).toBe('registerPlugins>@handle')
  expect([...document.querySelectorAll('#crumbs button')].map((one) => one.textContent)).toEqual([
    'src/main/ipc',
    'plugins:list',
    'registerPlugins>@handle'
  ])
  press('End')
  expect(focused()).toBe('Used by')
  press('Enter')
  await settled()
  // A letter goes to the next item that starts with it.
  press('p')
  expect(focused()).toBe('pluginsApi.list')
  press('Escape')
  expect(focused()).toBe('Used by')
  press('Escape')
  expect(document.activeElement).toBe(question)
  expect(names()).toContain('registerPlugins>@handle')
})

it('makes the user choose between twins before it follows either', async () => {
  await openPanel(TWIN_WORKSPACE)
  await search('items:save')
  itemNamed('items:save').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  const choices = ['registerNotes>@handle', 'registerTasks>@handle']
  expect(names().slice(2)).toEqual([
    '2 places answer this name. Open the one to follow.',
    ...choices
  ])
  expect(choices.map((name) => itemNamed(name).getAttribute('aria-expanded'))).toEqual([
    'false',
    'false'
  ])
  expect(calls('explorer.steps')).toEqual([])

  itemNamed(choices[1]!).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  itemNamed('Leads to').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  expect(names()).toContain('saveTask')
  expect(names()).not.toContain('saveNote')
  expect(itemNamed(choices[0]!).classList.contains('dim')).toBe(true)
  expect(itemNamed(choices[1]!).classList.contains('dim')).toBe(false)
})

it('ends a path where it comes back to itself', async () => {
  await openPanel(cyclicWorkspace(3))
  await search('ring:step-1')
  const open = async (name: string) => {
    items()
      .findLast((node) => nameOf(node) === name)!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settled()
  }
  for (const name of ['ring:step-1', 'Leads to', 'step1', 'step2', 'step0']) {
    await open(name)
  }
  const again = items().findLast((node) => nameOf(node) === 'step1')!
  expect(again.textContent).toContain('Already on this path')
  const asked = calls('explorer.steps').length
  await open('step1')
  expect(calls('explorer.steps')).toHaveLength(asked)
})

it('loads one page at a time and nothing before it is asked for', async () => {
  await openPanel(cyclicWorkspace(60))
  expect(feedback()).toBe('50 capabilities, and there are more.')
  expect(calls('explorer.capabilities')).toHaveLength(1)
  expect(calls('explorer.refresh')).toEqual([])
  expect(calls('explorer.handlers')).toEqual([])
  button('Load more capabilities').click()
  await settled()
  expect(feedback()).toBe('60 capabilities.')
  expect(find<HTMLButtonElement>('#more').hidden).toBe(true)
  expect(new Set(names()).size).toBe(62)
  expect(focused()).toBe('ring:step-9')

  itemNamed('ring:step-55').focus()
  await loadPanel(JSON.parse(JSON.stringify(panel.capture())))
  await vi.waitFor(() =>
    expect(nameOf(document.querySelector('[aria-selected="true"]'))).toBe('ring:step-55')
  )
})

it('drops the answer to a search that a later one replaced', async () => {
  const { ask } = await openPanel(APP_WORKSPACE)
  let release: (() => void) | undefined
  panel.invoke.mockImplementationOnce(async (command, input) => {
    const answer = await ask(command, input)
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return answer
  })
  find<HTMLInputElement>('#question').value = 'plugins:list'
  find<HTMLFormElement>('#search').dispatchEvent(new Event('submit', { cancelable: true }))
  await search('plugins.list')
  const shown = names()
  await vi.waitFor(() => expect(release).toBeDefined())
  release?.()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(names()).toEqual(shown)
  expect(names()).not.toContain('plugins:list')
})

it('stops the question behind an item that is closed while it loads', async () => {
  await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  panel.invoke.mockImplementationOnce(() => new Promise(() => {}))
  const capability = itemNamed('plugins:list')
  capability.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  const target = calls('explorer.handlers')[0]![1].requestId
  itemNamed('plugins:list').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  expect(calls('explorer.cancel').map(([, input]) => input.target)).toEqual([target])
  itemNamed('plugins:list').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  expect(names()).toContain('registerPlugins>@handle')
})

it('tells an unsupported question, an empty answer, an old index and a missing one apart', async () => {
  const { host } = await openPanel(APP_WORKSPACE)
  const asked = calls('explorer.capabilities').length
  await search('Why does plugins:list exist?')
  expect(find('[role="alert"]').textContent).toContain("can't answer that")
  expect(calls('explorer.capabilities')).toHaveLength(asked)
  await search('nothing-like-this')
  expect(feedback()).toContain('The index has nothing like that')

  host.state.disk.set('src/shared/later.ts', 'export const later = 1\n')
  await loadPanel()
  await vi.waitFor(() => expect(find('#freshness').textContent).toContain('Files changed'))
  expect(names()).toContain('plugins:list')

  await openPanel(APP_WORKSPACE, { indexed: false })
  expect(feedback()).toContain('not indexed yet')
  expect(names()).toEqual([])
  button('Build index').click()
  await vi.waitFor(() => expect(names()).toContain('plugins:list'))
  expect(button('Update index')).toBeDefined()
})

it('opens on the working files, not on a newer baseline that a comparison needed', async () => {
  const { refresh } = await openPanel(APP_WORKSPACE)
  await refresh({ tree: 'base', base: 'c'.repeat(40) })
  await loadPanel()
  const options = [...document.querySelectorAll('#index option')]
  expect(options.map(({ textContent }) => textContent)).toEqual([
    'w1 · Working files',
    'w1 · Last commit (not indexed)',
    'w1 · Base eeeeeee'
  ])
  expect(find<HTMLSelectElement>('#index').value).toBe(options[0]!.getAttribute('value'))
})

it('shows the newest index of a commit that two bases lead to', async () => {
  const { host, refresh } = await openPanel(APP_WORKSPACE)
  await refresh({ tree: 'base', base: 'b'.repeat(40) })
  host.state.headCommit = 'f'.repeat(40)
  // Indexes are told apart by the millisecond they were published in.
  await new Promise((resolve) => setTimeout(resolve, 5))
  const generationId = await refresh({ tree: 'base', base: 'c'.repeat(40) })
  await loadPanel()
  const index = find<HTMLSelectElement>('#index')
  const base = [...index.options].find(({ textContent }) => textContent === 'w1 · Base eeeeeee')!
  index.value = base.value
  index.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(calls('explorer.check').at(-1)![1]).toMatchObject({ generationId }))
})

it('opens a review of a workspace on its indexed folder, not on the baseline of the review', async () => {
  const { context, open, refresh } = await openPanel(APP_WORKSPACE, { indexed: false })
  await refresh({ within: 'src/main' })
  await refresh({ tree: 'base', base: 'c'.repeat(40) })
  const review = { kind: 'review', subject: 'review-8', index: { workspaceId: 'worktree:w1' } }
  const { resourceId } = await openContext(context(), review, open)
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() => expect(find('#context').textContent).toContain('Opened from a review.'))
  await settled()
  const { value } = find<HTMLSelectElement>('#index')
  const chosen = [...document.querySelectorAll('#index option')].find(
    (one) => one.getAttribute('value') === value
  )
  expect(chosen?.textContent).toBe('w1 · Working files · src/main')
  expect(names()).toContain('plugins:list')
})

it('clears everything when the grant is gone', async () => {
  const { host, refresh } = await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  host.state.granted = false
  itemNamed('plugins:list').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await vi.waitFor(() => expect(names()).toEqual([]))
  expect(find('[role="alert"]').textContent).toContain("Couldn't reach Code Intelligence")
  expect(document.body.textContent).not.toContain('plugins:list')

  // The index was erased with the grant, so a new one is needed.
  host.state.granted = true
  await search('plugins:list')
  await vi.waitFor(() => expect(feedback()).toContain('not indexed yet'))
  await refresh()
  await loadPanel()
  await vi.waitFor(() => expect(names()).toContain('plugins:list'))
})

it('shows the same items and keys in the diagram, and reads no path as markup', async () => {
  const channel = 'open:it'
  await openPanel({
    'src/main/<b>open.ts': `import { ipcMain } from 'electron'
ipcMain.handle('${channel}', () => run())
function run() {}
`
  })
  itemNamed(channel).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  const list = items().map((node) => [node.textContent, node.getAttribute('aria-level')])
  button('Diagram').click()
  expect(items().map((node) => [node.textContent, node.getAttribute('aria-level')])).toEqual(list)
  expect(nameOf(find('[aria-selected="true"]'))).toBe(channel)
  // One line for every item but the system itself.
  expect(document.querySelectorAll('#lines path')).toHaveLength(items().length - 1)
  expect(find('#tree').textContent).toContain('src/main/<b>open.ts')
  expect(document.querySelectorAll('main b')).toHaveLength(0)
  press('ArrowRight')
  expect(focused()).toBe('@handle')
})

it('shows cited lines and opens them through the host', async () => {
  const { citations, host } = await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  itemNamed('plugins:list').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  const source = names().find((name) => name?.startsWith('src/main/ipc/plugins.ts:'))!
  itemNamed(source).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await vi.waitFor(() => expect(find('.cited').textContent).toContain('ipcMain.handle'))
  button('Open changes').click()
  await vi.waitFor(() =>
    expect(citations.opened).toMatchObject([
      { path: 'src/main/ipc/plugins.ts', diff: { side: 'modified' } }
    ])
  )
  // The host says that the lines changed, which is no reason to try again.
  citations.check = { state: 'changed', reason: 'lines' }
  button('Open file').click()
  await vi.waitFor(() =>
    expect(find('[role="alert"]').textContent).toContain('This source changed after it was indexed')
  )
  citations.check = { state: 'available' }
  press('Escape')
  expect(find('#source').hasAttribute('hidden')).toBe(true)
  expect(focused()).toBe(source)

  host.state.disk.set('src/main/ipc/plugins.ts', 'export {}\n')
  press('Enter')
  await vi.waitFor(() => expect(find('#source .state').textContent).toContain('changed after'))
  expect(document.querySelector('#source pre')).toBeNull()
  expect(button('Open file')).toBeUndefined()
})

it('comes back to the same place after a reload, from what the host still allows', async () => {
  await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  itemNamed('plugins:list').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  itemNamed('Leads to').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
  itemNamed('listPlugins').focus()
  button('Diagram').click()
  const shown = names()
  const saved = JSON.parse(JSON.stringify(panel.capture()))
  expect(JSON.stringify(saved).length).toBeLessThan(32 * 1024)

  await loadPanel(saved)
  await vi.waitFor(() => expect(names()).toEqual(shown))
  expect(nameOf(find('[aria-selected="true"]'))).toBe('listPlugins')
  expect(button('Diagram').getAttribute('aria-pressed')).toBe('true')
  // The host names the workspace of the tab again, which is where the panel already is.
  panel.slot({
    slotId: 'explorer-workspace',
    projectKey: 'project:p1',
    workspaceKey: 'worktree:w1'
  })
  await settled()
  expect(names()).toEqual(shown)

  // A question about a project that is no longer granted says nothing in another one.
  await loadPanel({ ...saved, key: 'project:other' })
  await vi.waitFor(() => expect(names()).toContain('plugins.list'))
  expect(find<HTMLInputElement>('#question').value).toBe('')
})

it('restores a place that arrives while the panel is already opening', async () => {
  await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  const shown = names()
  const saved = JSON.parse(JSON.stringify(panel.capture()))
  const answer = panel.invoke.getMockImplementation()!
  /** Lets the first opening get its index before the projects for the restored place are known. */
  const restoreWhileListing = async (place: unknown) => {
    await settled()
    const listed = Promise.withResolvers<void>()
    panel.invoke
      .mockImplementationOnce(answer)
      .mockImplementationOnce(async (command, input) => {
        expect(command).toBe('explorer.indexes')
        panel.restore(place)
        const indexes = await answer(command, input)
        setTimeout(listed.resolve, 0)
        return indexes
      })
      .mockImplementationOnce(async (command, input) => {
        expect(command).toBe('explorer.projects')
        await listed.promise
        return answer(command, input)
      })
    await loadPanel()
  }
  await restoreWhileListing(saved)
  await vi.waitFor(() => expect(names()).toEqual(shown))
  expect(find<HTMLInputElement>('#question').value).toBe('plugins:list')

  await restoreWhileListing({ ...saved, key: 'project:other' })
  await vi.waitFor(() => expect(names()).toContain('plugins.list'))
  expect(find<HTMLInputElement>('#question').value).toBe('')
})

it('opens a workspace that a paired device knows by the path its panel never gets', async () => {
  const workspaceId = 'worktree:r1::/Users/dev/work/shop'
  const workspace = indexedWorkspace(APP_WORKSPACE, undefined, { workspaceId })
  await workspace.refresh()
  await workspace.refresh({ tree: 'head' })
  await openPanelOver(workspace, 'paired-device')
  const slot = { slotId: 'explorer-workspace', projectKey: 'project:p1', workspaceKey: workspaceId }
  panel.slot(slot)
  await vi.waitFor(() =>
    expect(find<HTMLSelectElement>('#index').selectedOptions[0]?.textContent).toBe(
      'shop · Working files'
    )
  )
  await search('plugins:list')
  const [shown, saved] = [names(), JSON.parse(JSON.stringify(panel.capture()))]

  await loadPanel(saved)
  await vi.waitFor(() => expect(names()).toEqual(shown))
  const read = calls('explorer.projects').length
  panel.slot(slot)
  await settled()
  expect(names()).toEqual(shown)
  expect(calls('explorer.projects')).toHaveLength(read)
})

it('opens a review by ID with only what it points at', async () => {
  const { context, open } = await openPanel({ ...APP_WORKSPACE, ...TWIN_WORKSPACE })
  const { resourceId } = await openContext(
    context(),
    {
      kind: 'review',
      subject: 'review-7',
      label: '<a href="https://example.com">Fix the list</a>',
      index: { workspaceId: 'worktree:w1' },
      starts: [
        { path: 'src/main/plugins/plugin-list.ts', symbol: 'listPlugins' },
        { transport: 'electron-ipc', name: 'items:save' },
        { path: 'src/main/plugins/plugin-list.ts', symbol: 'listPlugins' }
      ]
    },
    open
  )
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() => expect(names()).toEqual(['listPlugins', 'items:save']))
  await settled()
  expect(feedback()).toBe('2 places to start from.')
  expect(find('#context').textContent).toContain(
    'Opened from a review. <a href="https://example.com">Fix the list</a>'
  )
  expect(document.querySelectorAll('main a')).toHaveLength(0)
  button('Show all capabilities').click()
  await settled()
  expect(names()).toContain('plugins:list')
  expect(find('#context').hasAttribute('hidden')).toBe(true)

  // Named places have no contract to filter by, so this asks the whole index.
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() => expect(names()).toEqual(['listPlugins', 'items:save']))
  await settled()
  const transport = find<HTMLSelectElement>('#transport')
  transport.value = 'runtime-rpc'
  transport.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(names()).toContain('plugins.list'))
  expect(names()).not.toContain('plugins:list')
  expect(find('#context').hasAttribute('hidden')).toBe(true)

  panel.slot({
    slotId: 'explorer-workspace',
    projectKey: 'project:p1',
    resourceId: `context:${'0'.repeat(32)}`
  })
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('no longer available')
  )
  expect(names()).toContain('plugins:list')
})

const observed = () => find<HTMLElement>('#observed')
const marks = () =>
  items().flatMap((node) =>
    node.dataset.observed ? [[nameOf(node), node.dataset.observed] as const] : []
  )

async function click(name: string) {
  itemNamed(name).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
}

async function openLoopPath() {
  await search('loops:retry')
  for (const name of ['loops:retry', 'Leads to', 'relaunchLoopAgent', 'deliverIterationPrompt']) {
    await click(name)
  }
}

function showRecordedPath() {
  find<HTMLInputElement>('#run-files').value = 'steps.json'
  find<HTMLFormElement>('#observe').dispatchEvent(new Event('submit', { cancelable: true }))
}

/** The panel on the commit that an interrupted Loop recorded, after that run was imported. */
async function openRecordedLoop() {
  const files = { ...LOOP_WORKSPACE, ...LOOP_RETRY, 'steps.json': LOOP_STEPS }
  const workspace = await matchedWorkspace({ files })
  const { run, text } = LOOP_RUNS.failed
  const binding = loopBinding(workspace.host.workspaceId, run)
  const approvalId = await workspace.imported(text, { binding })
  await openPanelOver(workspace)
  await vi.waitFor(() => expect(find<HTMLElement>('#observe').hidden).toBe(false))
  await openLoopPath()
  showRecordedPath()
  await vi.waitFor(() => expect(observed().hidden).toBe(false))
  return { ...workspace, approvalId }
}

it('marks a recorded path on the tree and says the same as text, without reading a gap as absence', async () => {
  await openRecordedLoop()
  expect(marks()).toEqual([
    ['@handle', 'unknown'],
    ['relaunchLoopAgent', 'unknown'],
    ['relaunchAgentInNewTab', 'unknown'],
    ['deliverIterationPrompt', 'unknown'],
    ['sendAgentPrompt', 'observed']
  ])
  const missing = 'No span here, so it is not known whether this ran'
  expect(itemNamed('relaunchAgentInNewTab').textContent).toContain(missing)
  expect(itemNamed('relaunchLoopAgent').textContent).toContain('Not instrumented')
  expect(itemNamed('sendAgentPrompt').textContent).toContain('Recorded: Span 1, Span 4')

  expect(find('#run').textContent).toBe('loop-send-after-writing · loop-recovery · ci · aaaaaaa')
  const lines = [...observed().querySelectorAll('li')].map(({ textContent }) => textContent)
  expect(lines).toEqual(
    expect.arrayContaining([
      'Spans here: 4 of 5.',
      'Numbers missing from the sequence: 3.',
      'Only a share of the spans was kept: 80%.',
      'sendAgentPrompt: 2 attempts, where each later one repeats an earlier one: Span 1, Span 4',
      'Span 1 reported an error. Whether its work was done is not known. Repeated by Span 4.'
    ])
  )
  const launch = lines.find((line) => line?.startsWith('relaunchAgentInNewTab'))
  expect(launch).toContain(`Leads to · ${missing}`)

  const list = observed().textContent
  button('Diagram').click()
  expect(marks()).toHaveLength(5)
  expect(observed().textContent).toBe(list)
  button('Close recorded path').click()
  expect(marks()).toEqual([])
  expect(observed().hidden).toBe(true)
})

it('drops a recorded path with its index, and shows none of it on another one', async () => {
  const { refresh } = await openRecordedLoop()
  await refresh()
  const saved = JSON.parse(JSON.stringify(panel.capture()))
  await loadPanel(saved)
  await vi.waitFor(() => expect(marks()).toHaveLength(5))

  const index = find<HTMLSelectElement>('#index')
  index.value = JSON.stringify(['worktree:w1', 'working', null, null])
  index.dispatchEvent(new Event('change'))
  expect(observed().textContent).toBe('')
  await settled()
  expect(marks()).toEqual([])
  await openLoopPath()
  showRecordedPath()
  await vi.waitFor(() =>
    expect(find('[role="alert"]').textContent).toContain("doesn't prove which commit")
  )
  expect(marks()).toEqual([])
  expect(observed().hidden).toBe(true)
})

it('shows nothing of a run that was erased, and nothing again after a reload', async () => {
  const { approvalId, call } = await openRecordedLoop()
  const saved = JSON.parse(JSON.stringify(panel.capture()))
  const evidence = find<HTMLButtonElement>('[aria-label="Show evidence for sendAgentPrompt"]')
  evidence.click()
  await vi.waitFor(() => expect(evidence.parentElement?.textContent).toContain('Span 1 · 3 ms'))

  await call('erase_observations', { approvalId })
  evidence.click()
  await vi.waitFor(() => expect(observed().hidden).toBe(true))
  expect(marks()).toEqual([])
  expect(document.body.textContent).not.toContain('Span 1')
  await vi.waitFor(() => expect(find<HTMLElement>('#observe').hidden).toBe(true))

  await loadPanel(saved)
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('no longer available')
  )
  expect(marks()).toEqual([])
  expect(observed().textContent).toBe('')
})

const failure = () => find<HTMLElement>('#failure')
const addButtons = () =>
  [...failure().querySelectorAll('button')].filter(
    ({ textContent }) => textContent === 'Add to review notes'
  )
const showFailure = () =>
  find<HTMLFormElement>('#fail').dispatchEvent(new Event('submit', { cancelable: true }))

/** The panel with what happens when the answer to a launch is lost. */
async function openLostLaunch() {
  const workspace = await openPanel(LAUNCH_APP)
  await search('runs:launch')
  showFailure()
  expect(find('[role="alert"]').textContent).toContain('Select a step')
  for (const name of ['runs:launch', 'Leads to', 'launch', 'workers.start']) {
    await click(name)
  }
  find<HTMLSelectElement>('#fault').value = 'lost_acknowledgement'
  showFailure()
  await vi.waitFor(() => expect(addButtons()).toHaveLength(4))
  return workspace
}

it('leads from a failure to its first risk and back with the keyboard, and starts nothing', async () => {
  const { review } = await openLostLaunch()
  expect(find('#failure h2').textContent).toBe(
    'What if workers.start was carried out, and its answer is lost?'
  )
  expect(document.activeElement).toBe(find('#failure h2'))
  const text = failure().textContent
  expect(text).toMatch(/Stops: \d+/)
  expect(text).toContain('A retry can start workers.start twice')
  expect(text).toContain('workers.start runs again in a loop · limit MAX_ATTEMPTS = 3')
  expect(text).toContain('No test in this index leads to this code.')
  expect(text).toContain('Nobody approved them')
  expect(text).not.toMatch(/\{\w+\}|undefined/)

  const risk = find<HTMLButtonElement>('#failure button')
  for (const leave of [() => press('Escape'), () => button('Close source').click()]) {
    risk.focus()
    risk.click()
    await vi.waitFor(() => expect(find('#source').hasAttribute('hidden')).toBe(false))
    leave()
    expect(find('#source').hasAttribute('hidden')).toBe(true)
    expect(document.activeElement).toBe(risk)
  }
  press('Escape')
  expect(failure().hidden).toBe(true)
  expect(focused()).toBe('workers.start')
  expect(calls('explorer.note')).toEqual([])
  expect(calls('explorer.refresh')).toEqual([])
  expect(review.writes).toBe(0)
})

it('keeps a suggested check in the review notes once, and nothing of it without a grant', async () => {
  const { citations, host, review } = await openLostLaunch()
  panel.invoke.mockRejectedValueOnce(new Error('The host is offline'))
  showFailure()
  await vi.waitFor(() => expect(feedback()).toContain("Couldn't reach Code Intelligence"))
  expect(failure().hidden).toBe(true)
  expect(names()).toContain('workers.start')
  showFailure()
  await vi.waitFor(() => expect(addButtons()).toHaveLength(4))

  citations.check = { state: 'unsupported', reason: 'remote' }
  addButtons()[0]!.click()
  await vi.waitFor(() => expect(feedback()).toContain('on another computer'))
  expect(review.writes).toBe(0)
  citations.check = { state: 'available' }
  addButtons()[0]!.click()
  await vi.waitFor(() => expect(feedback()).toContain('Added to the review notes'))
  expect(review.added).toHaveLength(1)
  expect(document.activeElement?.textContent).toBe('It is started once')
  expect(addButtons()).toHaveLength(3)

  await loadPanel(JSON.parse(JSON.stringify(panel.capture())))
  await vi.waitFor(() => expect(addButtons()).toHaveLength(3))
  expect(failure().textContent).toContain('In the review notes')
  expect(review.writes).toBe(1)

  host.state.granted = false
  addButtons()[0]!.click()
  await vi.waitFor(() => expect(names()).toEqual([]))
  expect(failure().textContent).toBe('')
  expect(find<HTMLElement>('#fail').hidden).toBe(true)
  expect(review.writes).toBe(1)
})

/** The panel of a device on another computer, opened from a comparison the host made. */
async function openComparison(before = pluginPanels('before'), after = pluginPanels('after')) {
  const { workspace, ids, result } = await comparedCommits(before, after)
  const caller = await openPanelOver(workspace, 'paired-device')
  const { resourceId } = await openContext(
    caller.context(),
    {
      kind: 'range',
      subject: 'before..after',
      index: { generationId: ids.after },
      before: { generationId: ids.before }
    },
    workspace.open
  )
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() => expect(names()[0]).toBe('Retry limit changed'))
  await settled()
  return { ...workspace, ...caller, ids, result }
}

it('starts with what a comparison found, and leads from a change to its lines and its path', async () => {
  const { host, result } = await openComparison()
  expect(feedback()).toBe(`Behavioral changes: ${result.changes.length} of ${result.total}`)
  expect(find('#context').textContent).toContain('Opened from a comparison.')
  expect(find('#tree').getAttribute('aria-label')).toBe('Behavioral changes')

  find<HTMLInputElement>('#question').focus()
  press('ArrowDown')
  expect(focused()).toBe('Retry limit changed')
  press('Enter')
  const [, before, after] = items()
  expect(nameOf(before!)).toContain('Limit 2 (PLUGIN_LIST_MAX_RETRIES)')
  expect(before!.querySelector('.about')?.textContent).toBe('Before')
  expect(nameOf(after!)).toContain('No limit found')
  expect(find('#tree').textContent).toContain(
    'It could keep repeating for as long as its condition holds'
  )

  press('ArrowDown')
  press('Enter')
  press('ArrowDown')
  expect(focused()).toMatch(new RegExp(`^${PLUGIN_PANELS}:\\d+$`))
  press('Enter')
  await vi.waitFor(() =>
    expect(find('#source pre').textContent).toContain('PLUGIN_LIST_MAX_RETRIES')
  )
  // The lines are of the version before, and a device has no editor to open them in.
  expect(host.state.disk.get(PLUGIN_PANELS)).not.toContain('PLUGIN_LIST_MAX_RETRIES')
  expect(find('#source .state').textContent).toBe(
    'Open this on the computer that has the workspace.'
  )
  expect(button('Open file')).toBeUndefined()
  button('Close source').click()

  const place = find<HTMLElement>('.item.place')
  expect(nameOf(place)).toBe('schedulePluginListRetry')
  place.focus()
  press('Enter')
  await click('Used by')
  expect(calls('explorer.steps')).toHaveLength(1)
  const shown = names()
  await loadPanel(JSON.parse(JSON.stringify(panel.capture())))
  await vi.waitFor(() => expect(names()).toEqual(shown))
})

it('says what a comparison left out, also when it found nothing', async () => {
  const files = { 'src/a.ts': 'export const kept = 1' }
  const { workspace, ids } = await comparedCommits(files, files)
  const { ask } = await openPanelOver(workspace)
  const nothing = {
    status: 'ok',
    changes: [],
    total: 0,
    omitted: 0,
    notCompared: 2,
    partial: true,
    capturedAt: null,
    cursor: null
  }
  panel.invoke.mockImplementation(async (command, input) =>
    command === 'explorer.projects'
      ? { projects: [{ key: 'project:p1', label: 'Test' }] }
      : command === 'explorer.changes'
        ? nothing
        : ask(command, input)
  )
  const { resourceId } = await openContext(
    explorerCaller(workspace).context(),
    {
      kind: 'range',
      subject: 'same',
      index: { generationId: ids.after },
      before: { generationId: ids.before }
    },
    workspace.open
  )
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() =>
    expect(names()).toEqual([
      'Changed files that couldn’t be compared: 2',
      'Part of the code couldn’t be compared.'
    ])
  )
  expect(feedback()).toContain('This doesn’t prove that nothing changed.')
})

it('starts a comparison over when the next page no longer fits', async () => {
  const text = (call: string) => ({
    'src/a-module-with-a-long-name/in-a-deep-folder/steps.ts': `import { lock, send } from 'net-kit'\n${Array.from(
      { length: 70 },
      (_, at) => `export function step${at}(user) {\n  ${call}(user)\n}`
    ).join('\n')}`
  })
  const { workspace, ids } = await comparedCommits(text('lock'), text('send'))
  const { ask, context } = await openPanelOver(workspace)
  const { resourceId } = await openContext(
    context(),
    {
      kind: 'range',
      subject: 'many',
      index: { generationId: ids.after },
      before: { generationId: ids.before }
    },
    workspace.open
  )
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() =>
    expect(find<HTMLButtonElement>('#more').textContent).toBe('Load more changes')
  )
  await settled()
  const first = names()
  expect(first.length).toBeLessThan(60)
  panel.invoke.mockImplementationOnce(async (command, input) =>
    ask(command, { ...input, cursor: `${'a'.repeat(32)}.${'b'.repeat(32)}` })
  )
  button('Load more changes').click()
  await settled()
  expect(names()).toEqual(first)
  while (!find<HTMLButtonElement>('#more').hidden) {
    button('Load more changes').click()
    await settled()
  }
  expect(new Set(items().map((node) => node.dataset.id)).size).toBe(61)
  expect(names().at(-1)).toMatch(/^Changes that aren’t listed: \d+$/)
})

it('takes away what it shows when the grant ends, without a click', async () => {
  const { host } = await openComparison()
  await click('Retry limit changed')
  host.state.granted = false
  panel.recheck()
  await vi.waitFor(() => expect(names()).toEqual([]))
  expect(document.body.textContent).not.toContain('PLUGIN_LIST_MAX_RETRIES')
  // The grant is back, and so is the project, but nothing of what was open.
  host.state.granted = true
  panel.recheck()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(names()).toEqual([])
})

it('drops an answer that was on its way when the grant ended', async () => {
  const { ask, host } = await openPanel(APP_WORKSPACE)
  await click('plugins:list')
  const answers: (() => void)[] = []
  panel.invoke.mockImplementationOnce(async (command, input) => {
    const answer = await ask(command, input)
    await new Promise<void>((resolve) => answers.push(resolve))
    return answer
  })
  itemNamed('Used by').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  host.state.granted = false
  panel.recheck()
  await vi.waitFor(() => expect(names()).toEqual([]))
  answers[0]!()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(names()).toEqual([])
  expect(document.body.textContent).not.toContain('pluginsApi.list')
})

it('reads the same place from the index that replaced the one on screen', async () => {
  const { host, refresh } = await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  await click('plugins:list')
  const source = names().find((name) => name?.startsWith('src/main/ipc/plugins.ts:'))!
  itemNamed(source).focus()
  press('Enter')
  await vi.waitFor(() => expect(find('.cited').textContent).toContain('ipcMain.handle'))
  const path = 'src/main/ipc/plugins.ts'
  host.state.disk.set(path, `// moved down\n${host.state.disk.get(path)}`)
  await refresh()
  panel.recheck()
  await vi.waitFor(() => expect(feedback()).toContain('The index was replaced'))
  expect(find('#source').textContent).toBe('')
  expect(names()).not.toContain(source)
  expect(names()).toContain('registerPlugins>@handle')
  expect(find('#tree').contains(document.activeElement)).toBe(true)

  await settled()
  const [read, checked] = [calls('explorer.capabilities').length, calls('explorer.indexes').length]
  panel.recheck()
  await vi.waitFor(() => expect(calls('explorer.indexes')).toHaveLength(checked + 1))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(calls('explorer.capabilities')).toHaveLength(read)
})

it('answers a search from the index that replaced the one on screen', async () => {
  const { host, refresh } = await openPanel(APP_WORKSPACE)
  host.state.disk.set('src/shared/later.ts', 'export const later = 1\n')
  await refresh()
  await search('plugins:list')
  await vi.waitFor(() => expect(feedback()).toContain('The index was replaced'))
  expect(names()).toEqual(['src/main/ipc', 'plugins:list'])
  expect(find<HTMLInputElement>('#question').value).toBe('plugins:list')
})

it('hides everything while the host is offline, and comes back to the same place', async () => {
  await openPanel(APP_WORKSPACE)
  await search('plugins:list')
  await click('plugins:list')
  const shown = names()
  const answers = panel.invoke.getMockImplementation()!
  panel.invoke.mockRejectedValue(new Error('The host is offline'))
  panel.recheck()
  await vi.waitFor(() => expect(names()).toEqual([]))
  expect(feedback()).toContain("Couldn't reach Code Intelligence")
  panel.recheck()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(names()).toEqual([])

  panel.invoke.mockImplementation(answers)
  panel.recheck()
  await vi.waitFor(() => expect(names()).toEqual(shown))
})
