// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { openContext } from '../explorer/review-context'
import type { VerdictCase } from '../fixtures/approved-undo-turn'
import {
  button,
  calls,
  feedback,
  find,
  focused,
  names,
  openPanelOver,
  panel,
  settled
} from '../fixtures/explorer-panel'
import { LATER_EDIT, ONE_FILE, UNDO_FILE, UNDO_LINES } from '../fixtures/mapped-workspace'
import {
  click,
  clickItem,
  detailOf,
  hints,
  openRow,
  proofOf,
  rowOf,
  rows,
  section,
  show
} from '../fixtures/requirement-rows'
import { reviewedWorkspace } from '../fixtures/reviewed-workspace'
import { NOTES_FILE, UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

const TITLE = 'SC-3 · Keep a later edit on other lines'
const UNDO_TEXT = UNDO_WORKSPACE[UNDO_FILE.path]
const NOBODY_SAYS_SO = 'No review of the current files says so.'

type Reviewed = Awaited<ReturnType<typeof reviewedWorkspace>>

/** The version before beside the edited one, with the approved requirements of the objective. */
async function openComparison(workspace: Reviewed, after: string) {
  const caller = await openPanelOver(workspace)
  const { resourceId } = await openContext(
    caller.context(),
    {
      kind: 'range',
      subject: 'before..after',
      index: { generationId: after },
      before: { generationId: workspace.before }
    },
    workspace.open
  )
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() => expect(names()).not.toEqual([]))
  await settled()
  await click('Requirements')
}

async function linkEverything(workspace: Reviewed) {
  const { obligations } = await workspace.gaps({ show: 'all' })
  for (const { requirementId, scenarioId } of obligations) {
    await workspace.link(UNDO_LINES, { requirementId, scenarioId })
  }
}

beforeEach(() => {
  panel.invoke.mockReset()
})

it.each<[VerdictCase, string, RegExp, string]>([
  [
    'met',
    'Verified',
    /^Verified when checked at .+ of the current files passed\.$/,
    NOBODY_SAYS_SO
  ],
  [
    'edited',
    'Not verified',
    /^Not verified when .+ said “Verified”\. The files it looked at changed\.$/,
    NOBODY_SAYS_SO
  ],
  ['restored', 'Verified', /^Verified when checked/, NOBODY_SAYS_SO],
  [
    'late',
    'Not verified',
    /^Not verified\. Files changed while the review ran, so its answer covers no version of them\.$/,
    NOBODY_SAYS_SO
  ],
  [
    'partial',
    'Partly met',
    /^Not verified when checked at [^.]+\.$/,
    'A review of the current files found this partly met.'
  ]
])('says what a review of the case "%s" shows', async (reviews, word, verified, contradicted) => {
  const workspace = await reviewedWorkspace({ reviews })
  await workspace.link(UNDO_LINES, LATER_EDIT)
  await openPanelOver(workspace, 'paired-device')
  await click('Requirements')
  await show('all')
  expect(rows()).toContainEqual([TITLE, `Linked · ${word} · Links: 1`])
  await openRow('SC-3')
  expect(proofOf('SC-3')).toMatchObject({
    Verified: expect.stringMatching(verified),
    Contradicted: contradicted,
    Review: expect.stringContaining('darwin-arm64 · Evidence 9bcec882')
  })
})

it('claims nothing about a workspace that nobody could read', async () => {
  const workspace = await reviewedWorkspace({ reviews: 'unreadable' })
  await workspace.link(UNDO_LINES, LATER_EDIT)
  await openPanelOver(workspace)
  await click('Requirements')
  expect(hints()).toContain("The workspace couldn't be read, so nobody can say what is verified")
  expect(hints()).not.toContain('Verified: ')
  await show('all')
  expect(rows()).toContainEqual([TITLE, 'Linked · Links: 1'])
  await openRow('SC-3')
  expect(proofOf('SC-3')).toMatchObject({
    Verified: "Not known: the workspace couldn't be read.",
    Contradicted: "Not known: the workspace couldn't be read."
  })
})

it('goes from a requirement to the change in its code, and from that change back', async () => {
  const workspace = await reviewedWorkspace()
  await workspace.link(UNDO_LINES, LATER_EDIT)
  const after = await workspace.edit({
    [UNDO_FILE.path]: UNDO_TEXT.replace('merged === null', 'merged !== null')
  })
  await openComparison(workspace, after)
  await openRow('SC-3')
  expect(detailOf('SC-3')).toContain('not the versions you are comparing')
  expect(proofOf('SC-3')['Changed here']).toContain(
    'Condition reversed: undoFile (src/main/undo/undo-turn.ts)'
  )
  await click('Show change')
  expect(focused()).toBe('Condition reversed')

  await show('step')
  expect(rows()).toEqual([
    [TITLE, 'Out of date · The code changed · Objective watcher-1 · Links: 1']
  ])
  await openRow('SC-3')
  expect(proofOf('SC-3').Verified).toContain('The files it looked at changed.')
})

it('says that linked code did not change only for a link that still counts', async () => {
  const workspace = await reviewedWorkspace()
  await workspace.link(UNDO_LINES, LATER_EDIT)
  await workspace.reject(await workspace.link(UNDO_LINES, ONE_FILE), 'This is other code.')
  const guard = '  if (!draft) {\n    return null\n  }\n'
  const edited = { [NOTES_FILE]: UNDO_WORKSPACE[NOTES_FILE].replace(guard, '') }
  await openComparison(workspace, await workspace.edit(edited))
  await show('all')
  await openRow('SC-3')
  expect(proofOf('SC-3')['Changed here']).toBe('No change was found in the linked code.')
  await openRow('SC-2')
  expect(detailOf('SC-2')).toContain('Links')
  expect(proofOf('SC-2')).not.toHaveProperty('Changed here')
})

it('finds the requirement of code that is gone, and links nothing to it', async () => {
  const workspace = await reviewedWorkspace()
  await workspace.link(UNDO_LINES, LATER_EDIT)
  await openComparison(workspace, await workspace.edit({ [UNDO_FILE.path]: null }))
  expect(names()[0]).toBe('Function removed')
  await clickItem('Function removed')
  await show('step')
  expect(rows()).toEqual([
    [TITLE, 'Out of date · The code is gone · Objective watcher-1 · Links: 1']
  ])
  await openRow('SC-3')
  await click('Link the selected step')
  expect(feedback()).toContain('This code is gone in the version you are looking at')
  expect(document.querySelector('#requirements form')).toBeNull()
})

it('never says which function a change belongs to when several fit', async () => {
  const file = (functions: string) => ({
    'src/a.ts': `import { lock, send, store } from 'net-kit'\n${functions}`
  })
  const workspace = await reviewedWorkspace({
    files: file(`export function save(user) {
  lock(user)
  send(user)
  store(user)
  store.flush()
}`),
    reviews: 'missingRun'
  })
  await workspace.link({ kind: 'range', path: 'src/a.ts', symbol: 'save' }, LATER_EDIT)
  const parts = file(`export function saveRemote(user) {
  lock(user)
  send(user)
}
export function saveLocal(user) {
  store(user)
  store.flush()
}`)
  await openComparison(workspace, await workspace.edit(parts, 'missingRun'))
  expect(hints()).toContain('No independent review has run for this objective')
  await openRow('SC-3')
  expect(proofOf('SC-3')).toMatchObject({
    Verified: expect.stringContaining('No independent review has looked at this yet.'),
    'Changed here': expect.stringContaining('more than one function fits')
  })
  expect(detailOf('SC-3')).not.toContain('Function removed')
})

it('reads other reviews on demand, and copies the ID of the one that counts', async () => {
  const workspace = await reviewedWorkspace({ reviews: 'lateAfterPass' })
  await workspace.link(UNDO_LINES, LATER_EDIT)
  await openPanelOver(workspace, 'paired-device')
  await click('Requirements')
  await openRow('SC-3')
  const { length } = calls('explorer.gaps')
  button('Other reviews').focus()
  await click('Other reviews')
  expect(calls('explorer.gaps')).toHaveLength(length + 1)
  expect(find('.proof .history').textContent).toContain('Files changed while it ran')
  expect(document.activeElement).toBe(button('Other reviews'))
  expect(button('Other reviews').getAttribute('aria-expanded')).toBe('true')

  let copied = ''
  document.execCommand = () => {
    const { activeElement } = document
    copied = activeElement instanceof HTMLTextAreaElement ? activeElement.value : ''
    return true
  }
  button('Copy evidence ID').focus()
  await click('Copy evidence ID')
  expect(copied).toMatch(/^9bcec882[0-9a-f]{56}$/)
  expect(feedback()).toBe('Copied.')
  expect(document.activeElement).toBe(button('Copy evidence ID'))
})

it('says that nothing needs attention only when everything was read as it is now', async () => {
  const workspace = await reviewedWorkspace()
  await linkEverything(workspace)
  await openPanelOver(workspace)
  await click('Requirements')
  expect(rows()).toEqual([])
  expect(hints()).toContain('Nothing needs attention.')

  workspace.host.state.disk.set('src/later.ts', 'export const later = 1\n')
  await click('Close requirements')
  await click('Requirements')
  expect(rows()).toEqual([])
  expect(hints()).not.toContain('Nothing needs attention.')
  expect(hints()).toContain('No gaps were found in what could be checked.')
})

it('rests after a slow check of the files, and still takes the proof away with the grant', async () => {
  const workspace = await reviewedWorkspace()
  await workspace.link(UNDO_LINES, LATER_EDIT)
  await openPanelOver(workspace)
  const { state } = workspace.approval
  let now = performance.now()
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  state.whileVerifying = () => void (now += 3_000)
  await click('Requirements')
  await show('all')
  await openRow('SC-3')
  const { verified } = state
  const looks = calls('explorer.indexes').length
  panel.recheck()
  await vi.waitFor(() => expect(calls('explorer.indexes').length).toBeGreaterThan(looks))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(state.verified).toBe(verified)
  clock.mockRestore()

  workspace.host.state.granted = false
  panel.recheck()
  await vi.waitFor(() => expect(section().hidden).toBe(true))
  expect(document.body.textContent).not.toContain('9bcec882')
  expect(rowOf('SC-3')).toBeUndefined()
})
