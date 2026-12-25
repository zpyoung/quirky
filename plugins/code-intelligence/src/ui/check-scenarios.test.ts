// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { openContext } from '../explorer/review-context'
import { comparedCommits } from '../fixtures/compared-sources'
import {
  answered,
  button,
  calls,
  feedback,
  find,
  focused,
  items,
  loadPanel,
  nameOf,
  names,
  openPanelOver,
  panel,
  press,
  search,
  settled
} from '../fixtures/explorer-panel'
import {
  LATER_EDIT,
  mappedWorkspace,
  ONE_FILE,
  UNDO_FILE,
  UNDO_LINES
} from '../fixtures/mapped-workspace'
import { click, clickItem, detailOf, openRow, rowOf } from '../fixtures/requirement-rows'
import { UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

const SHOWN = 'SC-3 · Keep a later edit on other lines Objective watcher-1'
const GUESSES = 'These expectations are guesses from the source. Nobody approved them'
const NOT_FOR_THE_CHECK = 'was approved for its code, not for the check.'

const failure = () => find<HTMLElement>('#failure')
const checks = () => [...document.querySelectorAll<HTMLElement>('#failure [data-check]')]
const checkIds = () => checks().map(({ dataset }) => dataset.check)
/** What is shown as approved under each check, each text once. */
const approved = () => [
  ...new Set(
    checks().map((check) =>
      [...check.querySelectorAll('.approved li')].map(({ textContent }) => textContent).join('\n')
    )
  )
]

/** Asks what happens when the last of these steps fails. */
async function askFailure(...path: string[]) {
  for (const name of path) {
    items()
      .findLast((node) => nameOf(node) === name)!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settled()
  }
  find<HTMLSelectElement>('#fault').value = 'rejection'
  find<HTMLFormElement>('#fail').dispatchEvent(new Event('submit', { cancelable: true }))
  await vi.waitFor(() => expect(checks()).not.toEqual([]))
  await answered()
}

async function failingEdit() {
  await search('undo:file')
  await askFailure('undo:file', 'Leads to', 'undoFile', 'keepLaterEdit')
}

type Workspace = ReturnType<typeof mappedWorkspace>
const linkStep = async ({ link, stepTo }: Workspace) =>
  link(await stepTo(UNDO_FILE, 'keepLaterEdit'), LATER_EDIT)

async function linkedWorkspace() {
  const workspace = mappedWorkspace()
  await workspace.index()
  return { ...workspace, step: await linkStep(workspace) }
}

beforeEach(() => {
  panel.invoke.mockReset()
})

it.each(['desktop', 'paired-device'] as const)(
  'names the scenario approved for the code of a check to a %s, and leads to it and back',
  async (kind) => {
    const workspace = await linkedWorkspace()
    await openPanelOver(workspace, kind)
    await failingEdit()
    expect(approved()).toEqual([SHOWN])
    expect(failure().textContent).toContain(GUESSES)
    expect(failure().textContent).toContain(NOT_FOR_THE_CHECK)
    expect(failure().textContent).not.toContain(workspace.directory)

    const open = find<HTMLButtonElement>('#failure [data-scenario]')
    expect(open.getAttribute('aria-label')).toBe(
      'Show requirement: SC-3 · Keep a later edit on other lines'
    )
    open.focus()
    open.click()
    await settled()
    await answered()
    expect(document.activeElement).toBe(rowOf('SC-3'))
    expect(rowOf('SC-3').getAttribute('aria-expanded')).toBe('true')
    expect(detailOf('SC-3')).toContain('you edited a different part')
    expect(button('Requirements').getAttribute('aria-expanded')).toBe('true')
    press('Escape')
    press('Escape')
    expect(find<HTMLElement>('#requirements').hidden).toBe(true)
    expect(document.activeElement).toBe(open)
    expect(calls('explorer.mapping')).toEqual([])
  }
)

it('leaves a host path out of a title on a paired device', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  workspace.approval.approve((text) =>
    text.replace('Keep a later edit on other lines', 'See /Users/ana/notes.txt')
  )
  await linkStep(workspace)
  await openPanelOver(workspace, 'paired-device')
  await failingEdit()
  expect(approved()).toEqual(['SC-3 · See [redacted-path] Objective watcher-1'])
})

it.each<[string, (workspace: Workspace) => Promise<unknown>]>([
  [
    'a suggestion',
    async ({ propose, stepTo }) => propose(await stepTo(UNDO_FILE, 'keepLaterEdit'), LATER_EDIT)
  ],
  ['a rejected link', async (workspace) => workspace.reject(await linkStep(workspace), 'Wrong')],
  [
    'a link to a scenario that was approved with other words',
    async (workspace) => {
      await linkStep(workspace)
      workspace.approval.approve((text, id) =>
        id === 'R4' ? text.replace('a different part', 'another part') : text
      )
    }
  ],
  [
    'a gap that no code closes',
    async ({ link }) => link({ kind: 'missing', near: UNDO_FILE }, LATER_EDIT)
  ],
  [
    'a link while Heimdall is not running',
    async (workspace) => {
      await linkStep(workspace)
      workspace.approval.state.running = false
    }
  ],
  [
    'a link to an objective that the host no longer names',
    async (workspace) => {
      await linkStep(workspace)
      workspace.approval.state.listed = false
    }
  ],
  [
    'a link without a grant for approved requirements',
    async (workspace) => {
      await linkStep(workspace)
      workspace.approval.approvedRequirements.list = async () => {
        throw new Error('scope_denied')
      }
    }
  ]
])('reads the same with %s as without any link', async (_, arrange) => {
  const plain = mappedWorkspace()
  await plain.index()
  await openPanelOver(plain)
  await failingEdit()
  const [today, ids] = [failure().textContent, checkIds()]
  expect(today).toContain(GUESSES)

  const workspace = mappedWorkspace()
  await workspace.index()
  await arrange(workspace)
  await openPanelOver(workspace)
  await failingEdit()
  expect(failure().textContent).toBe(today)
  expect(checkIds()).toEqual(ids)
  expect(document.querySelector('#failure [data-scenario]')).toBeNull()
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('shows no approval for code that changed after it was linked', async () => {
  const workspace = await linkedWorkspace()
  const edited = UNDO_WORKSPACE[UNDO_FILE.path].replace("return 'undone'", "return 'done'")
  workspace.host.state.disk.set(UNDO_FILE.path, edited)
  await workspace.index()
  await openPanelOver(workspace)
  await failingEdit()
  expect(approved()).toEqual([''])
  expect(failure().textContent).not.toContain(NOT_FOR_THE_CHECK)
})

it('follows a decision without a word, and takes the line away with the grant', async () => {
  const workspace = await linkedWorkspace()
  const { host, reject, confirm, step } = workspace
  await openPanelOver(workspace)
  await failingEdit()
  const said = feedback()
  const named = checks()[0]!.querySelector('.name')
  find<HTMLButtonElement>('#failure [data-scenario]').focus()
  await reject(step, 'Wrong')
  panel.recheck()
  await answered()
  expect(approved()).toEqual([''])
  expect(document.activeElement).toBe(named)
  await confirm({ mappingId: step.mappingId, revision: step.revision + 1 })
  panel.recheck()
  await answered()
  expect(approved()).toEqual([SHOWN])
  expect(feedback()).toBe(said)

  host.state.granted = false
  panel.recheck()
  await answered()
  expect(failure().textContent).toBe('')
})

it('shows a scenario as soon as its link is confirmed beside the failure', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  await workspace.propose(UNDO_LINES, ONE_FILE)
  await openPanelOver(workspace)
  await failingEdit()
  expect(approved()).toEqual([''])
  await click('Requirements')
  await openRow('SC-2')
  await click('Confirm')
  await answered()
  expect(feedback()).toBe('Link confirmed.')
  expect(approved()).toEqual(['SC-2 · Undo one file Objective watcher-1'])
})

it('keeps the IDs of checks, so a note from before the link is not added again', async () => {
  const workspace = mappedWorkspace()
  await workspace.index()
  const { review } = await openPanelOver(workspace)
  await failingEdit()
  const ids = checkIds()
  button('Add to review notes').click()
  await vi.waitFor(() => expect(feedback()).toContain('Added to the review notes'))

  await linkStep(workspace)
  await loadPanel(JSON.parse(JSON.stringify(panel.capture())))
  await vi.waitFor(() => expect(checks()).not.toEqual([]))
  await answered()
  expect(approved()).toEqual([SHOWN])
  expect(checkIds()).toEqual(ids)
  expect(checks()[0]!.textContent).toContain('In the review notes')
  expect(review.added).toHaveLength(1)
  expect(review.added[0]!.body).not.toContain('SC-3')
})

it('names what the open comparison changed in the failing code, and selects it there', async () => {
  const after = UNDO_WORKSPACE[UNDO_FILE.path].replace(
    'if (now === file.after) {',
    "if (now === file.after && file.before !== '') {"
  )
  const { workspace, ids } = await comparedCommits(UNDO_WORKSPACE, {
    ...UNDO_WORKSPACE,
    [UNDO_FILE.path]: after
  })
  const { context } = await openPanelOver(workspace)
  const { resourceId } = await openContext(
    context(),
    {
      kind: 'range',
      subject: 'before..after',
      index: { generationId: ids.after },
      before: { generationId: ids.before }
    },
    workspace.open
  )
  panel.slot({ slotId: 'explorer-workspace', projectKey: 'project:p1', resourceId })
  await vi.waitFor(() =>
    expect(find('#context').textContent).toContain('Opened from a comparison.')
  )
  await settled()
  const [change = ''] = names()
  await clickItem(change)
  await askFailure('undoFile', 'Leads to', 'keepLaterEdit')
  expect(failure().textContent).toContain('Changed in this comparison')
  expect(failure().textContent).not.toContain('Changed since the indexed baseline')

  button('Show change').click()
  await settled()
  await answered()
  expect(focused()).toBe(change)
  expect(document.querySelector('[role="alert"]')).toBeNull()

  // Without the comparison there is nothing to select, and the checks stay.
  find<HTMLButtonElement>('#leave-context').click()
  await settled()
  expect(failure().textContent).not.toContain('Changed in this comparison')
  expect(checks()).not.toEqual([])
})
