// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import {
  button,
  calls,
  feedback,
  find,
  itemNamed,
  loadPanel,
  names,
  openPanelOver,
  panel,
  press,
  search,
  settled
} from '../fixtures/explorer-panel'
import { TWIN_WORKSPACE } from '../fixtures/explorer-workspace'
import {
  LATER_EDIT,
  mappedWorkspace,
  ONE_FILE,
  UNDO_FILE,
  UNDO_LINES
} from '../fixtures/mapped-workspace'
import { UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

const TWINS = { transport: 'electron-ipc', name: 'items:save' }

const section = () => find<HTMLElement>('#requirements')
const hints = () => find('#requirements .hints').textContent
const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('#requirements .row')].find(({ textContent }) =>
    textContent.startsWith(name)
  )!
const rows = () =>
  [...document.querySelectorAll('#requirements .row')].map((node) =>
    [...node.querySelectorAll('.name, .about')].map(({ textContent }) => textContent)
  )
const detailOf = (name: string) => rowOf(name).nextElementSibling!.textContent
const kept = () => document.activeElement?.textContent
const changes = () => calls('explorer.mapping').map(([, { change }]) => change)

async function click(name: string) {
  button(name).click()
  await settled()
}

async function openRow(name: string) {
  rowOf(name).click()
  await settled()
}

async function show(filter: string) {
  const select = find<HTMLSelectElement>('#requirements .filter')
  select.value = filter
  select.dispatchEvent(new Event('change'))
  await settled()
}

function write(text: string) {
  const field = find<HTMLTextAreaElement>('#requirements textarea')
  field.value = text
  field.dispatchEvent(new Event('input'))
}

async function send() {
  find('#requirements form').dispatchEvent(new Event('submit', { cancelable: true }))
  await settled()
}

async function clickItem(name: string) {
  itemNamed(name).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
}

beforeEach(() => {
  panel.invoke.mockReset()
})

it('says why there is nothing to list, and calls none of it a failed check', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  await openPanelOver(workspace)
  const { state } = workspace.approval
  const reasons: [() => unknown, string][] = [
    [() => (state.status = 'not-tracked'), 'runs without tracked requirements'],
    [() => (state.status = 'awaiting-approval'), 'still wait for your approval'],
    [() => (state.status = 'unsupported'), 'Another version of Quirky'],
    [() => (state.status = 'unreadable'), 'is damaged'],
    [() => (state.listed = false), 'has no objectives'],
    [() => (state.running = false), "Heimdall isn't running"]
  ]
  for (const [change, words] of reasons) {
    change()
    await click('Requirements')
    expect(hints()).toContain(words)
    expect(feedback()).toContain(words)
    expect(rows()).toEqual([])
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await click('Close requirements')
    expect(section().hidden).toBe(true)
    expect(kept()).toBe('Requirements')
  }
})

it('lists what was approved without an index, and offers no link it could not check', async () => {
  await openPanelOver(mappedWorkspace())
  await click('Requirements')
  expect(rows()).toEqual(
    [
      'R1 · Let me undo what an agent changed in one turn.',
      'SC-1 · Undo a small fix',
      'SC-2 · Undo one file',
      'SC-3 · Keep a later edit on other lines',
      'SC-6 · A file changes while the confirmation is open',
      'SC-13 · A command changed files'
    ].map((name) => [name, "Not known · This workspace isn't indexed"])
  )
  expect(hints()).toContain('Build the index to check them.')
  expect(hints()).toContain('Not known: 6')
  await openRow('SC-6')
  expect(detailOf('SC-6')).toContain('Requirement R5 · To preserve · Required')
  expect(detailOf('SC-6')).toContain('the confirmation is showing')
  expect(button('Link the selected step')).toBeUndefined()
})

it.each([
  ['desktop', 'on the Mac that has the workspace'],
  ['paired-device', 'on a paired device']
] as const)('lets a %s choose between places that look the same', async (kind, device) => {
  const workspace = mappedWorkspace({ files: { ...UNDO_WORKSPACE, ...TWIN_WORKSPACE } })
  await workspace.index()
  await workspace.propose(await workspace.stepTo(TWINS, 'registerNotes>@handle'), ONE_FILE)
  await openPanelOver(workspace, kind)
  await click('Requirements')
  expect(rows()).toContainEqual([
    'SC-2 · Undo one file',
    'Unresolved · More than one place fits · Links: 1'
  ])
  await openRow('SC-2')
  const places = [...document.querySelectorAll<HTMLInputElement>('#requirements [type="radio"]')]
  expect(places.map(({ checked }) => checked)).toEqual([false, false])
  await click('Confirm')
  expect(feedback()).toBe('Choose which place is meant first.')
  expect(changes()).toEqual([])

  places[1]!.checked = true
  places[1]!.dispatchEvent(new Event('change'))
  await click('Confirm')
  expect(feedback()).toBe('Link confirmed.')
  expect(changes()).toMatchObject([{ action: 'confirm', choice: 1 }])
  // The row needs no attention any more, so the keyboard goes to the top of the list.
  expect(rowOf('SC-2')).toBeUndefined()
  expect(document.activeElement).toBe(find('#requirements h2'))

  await show('all')
  expect(rows()).toContainEqual(['SC-2 · Undo one file', 'Linked · Links: 1'])
  await openRow('SC-2')
  expect(detailOf('SC-2')).toContain('src/main/ipc/tasks.ts')
  expect(detailOf('SC-2')).toContain('Suggested by an agent')
  expect(detailOf('SC-2')).toContain(`Confirmed in System Explorer ${device}`)
  expect(button('Confirm')).toBeUndefined()
})

it('warns before somebody confirms a suggestion that ends a rule', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  const expects = { rule: 'once', environments: ['ci'] }
  await workspace.link(UNDO_LINES, { ...ONE_FILE, expects })
  await workspace.propose(UNDO_LINES, ONE_FILE)
  await openPanelOver(workspace)
  await click('Requirements')
  await show('all')
  await openRow('SC-2')
  expect(detailOf('SC-2')).toContain('This version has no rule.')
})

it('links the selected step and closes a gap, and keeps what is written meanwhile', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  const gap = await workspace.link({ kind: 'missing' }, LATER_EDIT)
  await openPanelOver(workspace)
  await click('Requirements')
  await openRow('SC-3')
  expect(detailOf('SC-3')).toContain('Not in the code yet')
  button('Link the selected step').click()
  expect(feedback()).toBe('Select a step, a handler or a place in the code first.')

  await search('undo:file')
  await clickItem('undo:file')
  await clickItem('Leads to')
  await clickItem('undoFile')
  button('Link the selected step').click()
  const field = find<HTMLTextAreaElement>('#requirements textarea')
  expect(document.activeElement).toBe(field)
  await send()
  expect(feedback()).toBe('Say why this code does it first.')
  write('It keeps the later edit.')
  await workspace.link(UNDO_LINES, ONE_FILE)
  panel.recheck()
  await vi.waitFor(() => expect(rowOf('SC-2')).toBeUndefined())
  const again = find<HTMLTextAreaElement>('#requirements textarea')
  expect(document.activeElement).toBe(again)
  expect(again.value).toBe('It keeps the later edit.')

  const replaces = [...document.querySelectorAll<HTMLSelectElement>('#requirements form select')]
  replaces.at(-1)!.value = gap.linkId
  replaces.at(-1)!.dispatchEvent(new Event('change'))
  await send()
  expect(changes()).toMatchObject([
    {
      action: 'propose',
      link: {
        ...LATER_EDIT,
        targets: [{ kind: 'step', start: { path: 'src/main/undo/undo-handlers.ts' } }],
        rationale: 'It keeps the later edit.',
        confidence: 'medium',
        replaces: gap.linkId
      }
    }
  ])
  expect(await workspace.standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })
  expect(kept()).toBe('Confirm')
  await click('Confirm')
  expect(await workspace.standing()).toMatchObject({ 'SC-3': 'confirmed' })
})

it('still offers to close a gap after the code next to it changed', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  const gap = await workspace.link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  const edited = UNDO_WORKSPACE[UNDO_FILE.path].replace("return 'undone'", "return 'done'")
  workspace.host.state.disk.set(UNDO_FILE.path, edited)
  await workspace.index()
  await openPanelOver(workspace)
  await click('Requirements')
  await openRow('SC-3')
  expect(detailOf('SC-3')).toContain('The code changed')
  await search('undo:file')
  await clickItem('undo:file')
  await clickItem('Leads to')
  await clickItem('undoFile')
  button('Link the selected step').click()
  const selects = [...document.querySelectorAll<HTMLSelectElement>('#requirements form select')]
  expect([...selects.at(-1)!.options].map(({ value }) => value)).toEqual(['', gap.linkId])
})

it('rejects with a reason, and takes no decision about a link that changed meanwhile', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  const { mappingId } = workspace.changedLink(await workspace.propose(UNDO_LINES, ONE_FILE))
  await openPanelOver(workspace)
  await click('Requirements')
  await openRow('SC-2')
  await click('Reject')
  write('Wrong')
  press('Escape')
  expect(kept()).toBe('Reject')
  await click('Reject')
  expect(find<HTMLTextAreaElement>('#requirements textarea').value).toBe('')
  write('It undoes all of them.')
  await send()
  expect(feedback()).toBe('Link rejected.')
  expect(document.activeElement).toBe(rowOf('SC-2'))
  expect(detailOf('SC-2')).toContain('Rejected because: It undoes all of them.')
  await click('History')
  expect(find('.history').children).toHaveLength(2)

  await workspace.confirm({ mappingId, revision: 2 })
  await click('Confirm')
  expect(find('[role="alert"]').textContent).toContain('Somebody else decided about this link')
  expect(rowOf('SC-2')).toBeUndefined()
})

it('closes one thing at a time with Escape, and leaves the tree where it was', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  await workspace.link(UNDO_LINES, ONE_FILE)
  await openPanelOver(workspace)
  await search('undo:file')
  const shown = names()
  await click('Requirements')
  await show('all')
  await openRow('SC-2')
  await click('Show source')
  await vi.waitFor(() => expect(button('Close source')).toBeDefined())
  button('Close source').click()
  expect(kept()).toBe('Show source')
  press('Escape')
  expect(document.activeElement).toBe(rowOf('SC-2'))
  expect(rowOf('SC-2').getAttribute('aria-expanded')).toBe('false')
  press('Escape')
  expect(section().hidden).toBe(true)
  expect(kept()).toBe('Requirements')
  expect(names()).toEqual(shown)
})

it('goes from a scenario to its path and from that code back to its scenarios', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  await workspace.link(UNDO_LINES, ONE_FILE)
  await openPanelOver(workspace)
  await search('undo:turn')
  await click('Requirements')
  await show('all')
  await openRow('SC-2')
  await click('Show path')
  expect(find('#context').textContent).toContain('Opened from a requirement link.')
  expect(names()).toEqual(['undoFile', 'Used by', 'Leads to'])

  await show('step')
  expect(rows()).toEqual([['SC-2 · Undo one file', 'Linked · Objective watcher-1 · Links: 1']])
  await openRow('SC-2')
  expect(detailOf('SC-2')).toContain('Pi edited several files')
  await loadPanel(JSON.parse(JSON.stringify(panel.capture())))
  await vi.waitFor(() => expect(detailOf('SC-2')).toContain('Pi edited several files'))
  expect(names()).toEqual(['undoFile', 'Used by', 'Leads to'])

  await search('undo:turn')
  expect(find<HTMLElement>('#context').hidden).toBe(true)
  await clickItem('undo:turn')
  await vi.waitFor(() =>
    expect(hints()).toContain('No requirement is linked to the selected step.')
  )
})

it('takes the approved text away with the grant', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  await openPanelOver(workspace)
  await click('Requirements')
  expect(document.body.textContent).toContain('Undo one file')
  workspace.host.state.granted = false
  panel.recheck()
  await vi.waitFor(() => expect(section().hidden).toBe(true))
  expect(document.body.textContent).not.toContain('Undo one file')
})
