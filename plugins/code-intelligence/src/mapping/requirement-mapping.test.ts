import { expect, it } from 'vitest'
import { TWIN_WORKSPACE } from '../fixtures/explorer-workspace'
import {
  LATER_EDIT,
  mappedWorkspace,
  ONE_FILE,
  says,
  UNDO_FILE,
  UNDO_LINES,
  UNDO_TEST
} from '../fixtures/mapped-workspace'
import { UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

const UNMAPPED = {
  R1: 'unmapped',
  'SC-1': 'unmapped',
  'SC-2': 'unmapped',
  'SC-3': 'unmapped',
  'SC-6': 'unmapped',
  'SC-13': 'unmapped'
}
const UNDO = UNDO_WORKSPACE[UNDO_FILE.path]
const UNDO_EDITED = UNDO.replace("return 'undone'", "return 'done'")
const HANDLERS = 'src/main/undo/undo-handlers.ts'
/** All of `keepLaterEdit`, and one of the two handlers. */
const LATER_LINES = { ...UNDO_LINES, path: 'src/main/undo/later-edit.ts' }
const HANDLER = { kind: 'range', path: HANDLERS, lines: { start: 5, end: 5 } }
const [HEAD = '', REST = ''] = UNDO.split('export async function undoFile')
const [BODY = '', TURN = ''] = REST.split('export async function undoTurn')

/** One scenario on a call and one on a whole function, both confirmed. */
async function linked() {
  const workspace = mappedWorkspace()
  await workspace.index()
  const step = await workspace.link(await workspace.stepTo(UNDO_FILE, 'keepLaterEdit'), LATER_EDIT)
  const range = await workspace.link(UNDO_LINES, ONE_FILE)
  const { host, index, standing } = workspace
  return {
    ...workspace,
    step,
    range,
    /** Writes files, or removes them when they are null, and says what that did to the links. */
    async edit(files: Record<string, string | null>) {
      for (const [path, text] of Object.entries(files)) {
        if (text === null) {
          host.state.disk.delete(path)
        } else {
          host.state.disk.set(path, text)
        }
      }
      await index()
      const { 'SC-2': oneFile, 'SC-3': laterEdit } = await standing()
      return [oneFile, laterEdit]
    }
  }
}

it('lists everything that was approved before anything is linked', async () => {
  const { index, standing, trace, approval } = mappedWorkspace()
  expect(await trace({ objectiveId: 'watcher-1' })).toMatchObject({
    generation: null,
    counts: { unavailable: 6, unmapped: 0 },
    checkOutcomes: 'unavailable',
    ownership: 'unavailable'
  })
  await index()
  expect(await standing()).toEqual(UNMAPPED)
  // Words around a scenario ask for something too, and a half scenario must not get lost.
  approval.approve((text, id) =>
    id === 'R3'
      ? `${text}\n\n---\nIt never needs a Git repository.`
      : id === 'R4'
        ? '**SC-3: Later**\n**Given** an edit'
        : text
  )
  const { obligations } = await trace({ objectiveId: 'watcher-1' })
  expect(obligations).toMatchObject([
    { requirementId: 'R1', scenarioId: null, rest: { reason: 'other_text' } },
    { requirementId: 'R2', scenarioId: 'SC-1' },
    { requirementId: 'R3', scenarioId: 'SC-2' },
    { requirementId: 'R3', scenarioId: null, rest: { text: 'It never needs a Git repository.' } },
    { requirementId: 'R4', scenarioId: null, rest: { reason: 'incomplete_scenario' } },
    { requirementId: 'R5', scenarioId: 'SC-6' },
    { requirementId: 'R6', scenarioId: 'SC-13' }
  ])
})

it('keeps a link with its scenario when the approval changes around it', async () => {
  const { approval, standing, linksOf } = await linked()
  const mapped = { ...UNMAPPED, 'SC-2': 'confirmed', 'SC-3': 'confirmed' }
  expect(await standing()).toEqual(mapped)
  // The second revision swaps both scenarios. The third one rewords SC-3.
  approval.state.revision = 2
  expect(await standing()).toEqual(mapped)
  expect(await linksOf('SC-2')).toMatchObject([{ notices: ['source_advanced'] }])
  approval.state.revision = 3
  expect(await standing()).toEqual({ ...mapped, 'SC-3': 'stale: scenario_changed' })

  approval.state.revision = 1
  const text = (id: string) =>
    approval.state.revisions[0]!.requirements.find((one) => one.id === id)!.text
  const both = `1. ${text('R2').replace('both files', 'all files')}\n2. ${text('R3')}`
  approval.approve((own, id) => (id === 'R2' ? both : id === 'R3' ? null : own))
  expect(await standing()).toEqual(mapped)
  expect(await linksOf('SC-2')).toMatchObject([
    { notices: ['source_advanced', 'requirement_changed'] }
  ])
})

it('lets a person choose between handlers and functions that look the same', async () => {
  const workspace = mappedWorkspace({ files: { ...UNDO_WORKSPACE, ...TWIN_WORKSPACE } })
  const { index, stepTo, propose, confirm, standing, changedLink, host, linksOf } = workspace
  await index()
  const start = { transport: 'electron-ipc', name: 'items:save' }
  const handler = await stepTo(start, 'registerNotes>@handle')
  const twins = changedLink(await propose(handler, ONE_FILE))
  expect(says(twins)).toBe('unresolved: several_candidates')
  expect(twins.alternatives.map(({ path }) => path)).toEqual([
    'src/main/ipc/notes.ts',
    'src/main/ipc/tasks.ts'
  ])
  expect(await confirm(twins)).toMatchObject({ status: 'refused', reason: 'choice_required' })
  expect(await standing()).toMatchObject({ 'SC-2': 'unresolved: several_candidates' })
  expect(await confirm(twins, { choice: 1 })).toMatchObject({ link: { status: 'confirmed' } })
  expect(await standing()).toMatchObject({ 'SC-2': 'confirmed' })

  const drafts = 'src/main/notes/note-drafts.ts'
  const similar = changedLink(
    await propose({ kind: 'range', path: drafts, lines: { start: 2, end: 2 } }, LATER_EDIT)
  )
  expect(says(similar)).toBe('unresolved: several_candidates')
  expect(await confirm(similar, { choice: 0 })).toMatchObject({ link: { status: 'confirmed' } })
  // What is left does the same, which doesn't make it the function that somebody chose.
  host.state.disk.delete(drafts)
  await index()
  expect((await linksOf('SC-3')).map(says)).toEqual(['unresolved: several_candidates'])
})

it('offers every place again after a person rejected the one they chose', async () => {
  const { index, propose, confirm, reject, changedLink, linksOf } = mappedWorkspace()
  await index()
  const lines = { start: 2, end: 2 }
  const both = changedLink(
    await propose({ kind: 'range', path: 'src/main/notes/note-drafts.ts', lines }, ONE_FILE)
  )
  const chosen = changedLink(await confirm(both, { choice: 1 }))
  expect(chosen.alternatives.map(({ now }) => now !== null)).toEqual([false, true])
  await reject(chosen, 'Wrong place')
  const [rejected] = await linksOf('SC-2')
  expect(rejected).toMatchObject({
    status: 'rejected',
    alternatives: [
      { now: { path: 'src/main/notes/note-drafts.ts' } },
      { now: { path: 'src/main/tasks/task-drafts.ts' } }
    ]
  })
  expect(await confirm(rejected!, { choice: 0 })).toMatchObject({
    link: { status: 'confirmed', choice: 0 }
  })
})

it('says that two suggestions for different places are open', async () => {
  const { index, propose, standing } = mappedWorkspace()
  await index()
  await propose(UNDO_LINES, ONE_FILE)
  expect(await standing()).toMatchObject({ 'SC-2': 'proposed' })
  expect(await propose(UNDO_LINES, ONE_FILE)).toMatchObject({ created: false })
  await propose(
    { kind: 'range', path: 'src/main/undo/later-edit.ts', lines: { start: 3, end: 3 } },
    ONE_FILE
  )
  expect(await standing()).toMatchObject({ 'SC-2': 'unresolved: several_proposals' })
})

it('makes only the links stale whose code changed, and brings them back with it', async () => {
  const { edit, linksOf } = await linked()
  const { path } = UNDO_FILE
  expect(
    await edit({
      [path]: `${HEAD}export const RETRIES = 3\nexport async function undoFile${REST}`,
      'src/main/notes/note-drafts.ts': null,
      'src/main/notes/drafts.ts': UNDO_WORKSPACE['src/main/notes/note-drafts.ts']
    })
  ).toEqual(['confirmed', 'confirmed'])
  const moved = 'src/main/undo/undo-file.ts'
  expect(
    await edit({
      [moved]: `${HEAD}export async function undoFile${BODY}`,
      [path]: `import { undoFile } from './undo-file'
export type { TurnFile } from './undo-file'
export async function undoTurn${TURN}`
    })
  ).toEqual(['confirmed', 'confirmed'])
  expect(await linksOf('SC-2')).toMatchObject([
    { notices: ['moved'], alternatives: [{ path, now: { path: moved } }] }
  ])
  // The same text can call something else.
  const other = 'src/main/undo/other-edit.ts'
  expect(
    await edit({
      [moved]: null,
      [other]: 'export function keepLaterEdit() {\n  return null\n}\n',
      [path]: UNDO.replace('./later-edit', './other-edit')
    })
  ).toEqual(['stale: code_changed', 'stale: step_gone'])
  expect(await edit({ [other]: null, [path]: UNDO_EDITED })).toEqual([
    'stale: code_changed',
    'stale: code_changed'
  ])
  expect(await edit({ [path]: null })).toEqual(['stale: code_gone', 'stale: code_gone'])
  expect(await edit({ [path]: UNDO })).toEqual(['confirmed', 'confirmed'])
})

it('finds a handler again after another one was written above it', async () => {
  const { index, link, propose, linksOf, standing, host } = mappedWorkspace()
  await index()
  const path = HANDLERS
  await link(HANDLER, ONE_FILE)
  const symbol = (await linksOf('SC-2'))[0]?.alternatives[0]?.symbol
  // System Explorer names the function that somebody selected, and that is the same link.
  expect(await propose({ kind: 'range', path, symbol }, ONE_FILE)).toMatchObject({
    created: false
  })
  const above = "  ipcMain.handle('undo:status', () => null)\n  ipcMain.handle('undo:turn'"
  host.state.disk.set(path, UNDO_WORKSPACE[path].replace("  ipcMain.handle('undo:turn'", above))
  await index()
  expect(await standing()).toMatchObject({ 'SC-2': 'confirmed' })
})

it('keeps the older link as history once a person confirmed a new one', async () => {
  const { edit, link, standing, linksOf } = await linked()
  await edit({ [UNDO_FILE.path]: UNDO_EDITED })
  await link(UNDO_LINES, ONE_FILE)
  expect(await standing()).toMatchObject({ 'SC-2': 'confirmed', 'SC-3': 'stale: code_changed' })
  expect((await linksOf('SC-2')).map(says)).toEqual(['confirmed', 'stale: code_changed'])
})

it('keeps showing links whose scenario is no longer approved', async () => {
  const { approval, rows } = await linked()
  approval.approve((text, id) => (id === 'R4' ? null : id === 'R3' ? 'Undo works per file.' : text))
  const left = (await rows()).filter(({ links }) => links.length > 0)
  expect(left.map((one) => [one.is, one.scenarioId, says(one)])).toEqual([
    ['orphan', 'SC-3', 'stale: requirement_retired'],
    ['orphan', 'SC-2', 'stale: scenario_gone']
  ])
  expect((await rows()).find(({ requirementId }) => requirementId === 'R3')).toMatchObject({
    is: 'obligation',
    scenarioId: null,
    status: 'unmapped'
  })
})

it('needs both the scenario and the code to stay, and never takes a test for a link', async () => {
  const workspace = await linked()
  const { approval, link, propose, standing, linksOf, edit } = workspace
  const gap = await link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  expect(says(gap)).toBe('unresolved: missing_code')
  expect(await standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })

  approval.state.revision = 3
  expect(await standing()).toMatchObject({ 'SC-3': 'stale: scenario_changed' })
  expect((await linksOf('SC-3')).map(says)).toEqual([
    'stale: scenario_changed',
    'stale: scenario_changed'
  ])
  approval.state.revision = 1
  expect(await edit({ [UNDO_FILE.path]: UNDO_EDITED })).toEqual([
    'stale: code_changed',
    'stale: code_changed'
  ])
  expect((await linksOf('SC-3')).map(says)).toEqual(['stale: code_changed', 'stale: code_changed'])

  await edit({ [UNDO_FILE.path]: UNDO })
  await propose(UNDO_TEST, { requirementId: 'R2', scenarioId: 'SC-1' })
  expect(await standing()).toMatchObject({ 'SC-1': 'unmapped: tests_only' })

  await link(LATER_LINES, { ...LATER_EDIT, replaces: gap.linkId })
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })
})

it('keeps a missing branch in sight after an edit next to it or in the scenario', async () => {
  const { index, link, standing, linksOf, approval, host, trace, reject } = mappedWorkspace()
  await index()
  await link(LATER_LINES, LATER_EDIT)
  const gap = await link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  expect(await standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })

  host.state.disk.set(UNDO_FILE.path, UNDO_EDITED)
  await index()
  expect((await linksOf('SC-3')).map(says)).toEqual(['confirmed', 'stale: code_changed'])
  expect(await standing()).toMatchObject({ 'SC-3': 'stale: code_changed' })
  expect(await trace({ objectiveId: 'watcher-1' })).toMatchObject({
    counts: { confirmed: 0, stale: 1 }
  })

  host.state.disk.set(UNDO_FILE.path, UNDO)
  await index()
  approval.state.revision = 3
  await link(LATER_LINES, LATER_EDIT)
  expect(await standing()).toMatchObject({ 'SC-3': 'stale: scenario_changed' })
  // The gap can still be closed without saying again that it is there.
  await link(HANDLER, { ...LATER_EDIT, replaces: gap.linkId })
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })

  approval.state.revision = 1
  expect(await standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })
  await reject(gap, 'It is there after all.')
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })
})

it('opens a gap again when the link that closed it no longer holds', async () => {
  const { index, link, standing, linksOf, approval, host, trace } = mappedWorkspace()
  await index()
  await link(LATER_LINES, LATER_EDIT)
  const gap = await link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  const closer = await link(HANDLER, { ...LATER_EDIT, replaces: gap.linkId })
  /** What closed the gap, in the list, by itself and from the code it is near. */
  const expectClosedBy = async (closedBy: string | null) => {
    const listed = (await linksOf('SC-3')).filter(({ linkId }) => linkId === gap.linkId)
    expect(listed).toMatchObject([{ closedBy }])
    expect(await trace({ linkId: gap.linkId })).toMatchObject({ versions: [{ closedBy }] })
    expect(await trace(UNDO_FILE)).toMatchObject({
      links: [{ link: { linkId: gap.linkId, closedBy } }]
    })
  }
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })
  await expectClosedBy(closer.linkId)

  host.state.disk.delete(HANDLERS)
  await index()
  expect(await standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })
  await expectClosedBy(null)
  host.state.disk.set(HANDLERS, UNDO_WORKSPACE[HANDLERS])
  await index()
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })

  // The new wording needs the branch as well, and nobody has linked it for that yet.
  approval.state.revision = 3
  await link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  await link(LATER_LINES, LATER_EDIT)
  expect(await standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })
  approval.state.revision = 1
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })
})

it('takes a gap that a person confirms after another one was closed for a new one', async () => {
  const { index, link, standing, host } = mappedWorkspace()
  await index()
  const gap = await link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  await link(HANDLER, { ...LATER_EDIT, replaces: gap.linkId })
  host.state.disk.set(UNDO_FILE.path, UNDO_EDITED)
  await index()
  expect(await standing()).toMatchObject({ 'SC-3': 'confirmed' })
  await link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  expect(await standing()).toMatchObject({ 'SC-3': 'unresolved: missing_code' })
})

it('leads from code back to what it was linked to', async () => {
  const { trace, stepTo, approval } = await linked()
  const scenariosAt = async (of: object) => {
    const { links } = await trace(of)
    return links
  }
  expect(await scenariosAt(UNDO_FILE)).toMatchObject([
    {
      scenarioId: 'SC-3',
      title: 'Keep a later edit on other lines',
      link: { status: 'confirmed' }
    },
    { scenarioId: 'SC-2', title: 'Undo one file' }
  ])
  expect(await scenariosAt({ path: 'src/main/undo/later-edit.ts' })).toMatchObject([
    { scenarioId: 'SC-3' }
  ])
  expect(await scenariosAt({ path: 'src/main/notes/note-drafts.ts' })).toEqual([])
  const { start, stepId } = await stepTo(UNDO_FILE, 'keepLaterEdit')
  expect(await scenariosAt({ start, stepId })).toMatchObject([
    { scenarioId: 'SC-3' },
    { scenarioId: 'SC-2' }
  ])
  approval.state.listed = false
  expect(await scenariosAt(UNDO_FILE)).toEqual([])
})
