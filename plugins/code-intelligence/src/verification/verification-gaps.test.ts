import { expect, it } from 'vitest'
import { UNDO_OBJECTIVE } from '../fixtures/approved-undo-turn'
import { LATER_EDIT, ONE_FILE, UNDO_FILE, UNDO_LINES } from '../fixtures/mapped-workspace'
import { inShort, reviewedWorkspace } from '../fixtures/reviewed-workspace'
import { UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

const { path: UNDO } = UNDO_FILE
const CONFLICT = "  if (merged === null) {\n    return 'conflict'\n  }\n"
const WITHOUT_CONFLICT = { [UNDO]: UNDO_WORKSPACE[UNDO].replace(CONFLICT, '') }
const R4 = { objectiveId: UNDO_OBJECTIVE, requirementId: 'R4' }

it('shows the scenario whose required branch was removed, whatever passed before', async () => {
  const { link, edit, changedGaps } = await reviewedWorkspace()
  await link(UNDO_LINES, LATER_EDIT)
  const before = await changedGaps({ show: 'all' })
  expect(inShort(before)['SC-3']).toEqual(['confirmed', '', 'verified'])
  const { evidenceId } = before.requirements['R4']!

  await edit(WITHOUT_CONFLICT)
  const after = await changedGaps()
  expect(inShort(after)).toMatchObject({
    'SC-2': ['unmapped', '', 'files_changed'],
    'SC-3': ['stale: code_changed', 'guard_removed undoFile', 'files_changed'],
    // This one passed on files that nobody touched.
    'SC-13': ['unmapped', '', 'verified']
  })
  expect(after.requirements['R4']).toMatchObject({
    verified: false,
    coverage: 'result_stale',
    recorded: 'met',
    evidenceId
  })
  expect(after.compared).toMatchObject({ complete: true, unlinked: { count: 0, ids: [] } })

  await edit({ [UNDO]: UNDO_WORKSPACE[UNDO] }, 'restored')
  const restored = await changedGaps({ show: 'all' })
  expect(inShort(restored)['SC-3']).toEqual(['confirmed', '', 'verified'])
  expect(restored.requirements['R4']!.evidenceId).toBe(evidenceId)
})

it('says which changes no link leads to', async () => {
  const { edit, changedGaps } = await reviewedWorkspace()
  await edit(WITHOUT_CONFLICT)
  const { compared, obligations } = await changedGaps()
  expect(compared?.unlinked).toEqual({ count: 1, ids: [expect.any(String)] })
  expect(obligations.flatMap(({ changeIds }) => changeIds)).toEqual([])
  expect((await changedGaps({ show: 'changed' })).obligations).toEqual([])
})

it('counts a branch that was removed inside a callback for the linked function', async () => {
  const path = 'src/main/undo/undo-all.ts'
  const undoAll = (guard: string) => `import { undoFile, type TurnFile } from './undo-turn'
export async function undoAll(files: TurnFile[]) {
  await Promise.all(
    files.map(async (file) => {
${guard}      await undoFile(file)
    })
  )
}
`
  const guard = "      if (file.path === '') {\n        return\n      }\n"
  const files = { ...UNDO_WORKSPACE, [path]: undoAll(guard) }
  const { link, edit, changedGaps } = await reviewedWorkspace({ files })
  await link({ kind: 'range', path, symbol: 'undoAll' }, LATER_EDIT)
  await edit({ [path]: undoAll('') })
  const [row, ...others] = (await changedGaps({ show: 'changed' })).obligations
  expect(row).toMatchObject({ scenarioId: 'SC-3', status: 'stale', unresolvedChangeIds: [] })
  expect(others).toEqual([])
  const { changes } = await changedGaps({ show: 'changed' })
  expect(row!.changeIds.map((id) => changes[id])).toContainEqual(
    expect.objectContaining({ kind: 'guard_removed', symbol: 'undoAll>@map' })
  )
})

const NET = "import { lock, send, store } from 'net-kit'\n"
const WHOLE = `${NET}export function save(user) {
  lock(user)
  send(user)
  store(user)
  store.flush()
}`
const PARTS = `${NET}export function saveRemote(user) {
  lock(user)
  send(user)
}
export function saveLocal(user) {
  store(user)
  store.flush()
}`
const NOTHING = 'export {}\n'

it.each([
  ['split', { 'src/a.ts': WHOLE }, { 'src/a.ts': PARTS }, 'save'],
  ['merged', { 'src/a.ts': PARTS }, { 'src/a.ts': WHOLE }, 'saveRemote'],
  [
    'split into another file',
    { 'src/a.ts': WHOLE, 'src/b.ts': NOTHING },
    { 'src/a.ts': NOTHING, 'src/b.ts': PARTS },
    'save'
  ],
  [
    'merged into another file',
    { 'src/a.ts': PARTS, 'src/b.ts': NOTHING },
    { 'src/a.ts': NOTHING, 'src/b.ts': WHOLE },
    'saveRemote'
  ]
])('never says what became of linked code that was %s', async (_name, files, edited, symbol) => {
  const { link, edit, changedGaps, approval } = await reviewedWorkspace({
    files,
    reviews: 'missingRun'
  })
  await link({ kind: 'range', path: 'src/a.ts', symbol }, LATER_EDIT)
  await edit(edited, 'missingRun')
  for (const paths of [undefined, ...Object.keys(files).map((path) => [path])]) {
    const answer = await changedGaps({ show: 'changed', ...(paths ? { paths } : {}) })
    expect(inShort(answer)).toEqual({
      'SC-3': ['stale: code_gone', '? match_ambiguous save', 'no_review']
    })
    expect(answer.obligations[0]!.changeIds).toEqual([])
    expect(answer.requirements['R4']).toMatchObject({ verified: false, coverage: 'no_result' })
  }
  // The verifier read the files. What this comparison can't tell is no evidence against that.
  approval.state.reviews = 'met'
  expect(inShort(await changedGaps({ show: 'changed' }))).toEqual({
    'SC-3': ['stale: code_gone', '? match_ambiguous save', 'verified']
  })
})

it('calls a requirement verified only for a current independent pass on its own words', async () => {
  const { link, gaps, approval } = await reviewedWorkspace({ reviews: 'missingRun' })
  await link(UNDO_LINES, LATER_EDIT)
  const linked = await gaps()
  expect(linked).toMatchObject({
    verification: { state: 'read', hasResults: false },
    counts: { links: { confirmed: 1 }, requirements: { total: 6, planned: 5, verified: 0 } }
  })
  expect(inShort(linked)['SC-3']).toEqual(['confirmed', '', 'no_review'])

  approval.state.reviews = 'missing'
  const reviewed = await gaps({ show: 'all' })
  expect(reviewed).toMatchObject({ counts: { requirements: { verified: 5, contradicted: 1 } } })
  expect(reviewed.requirements).toMatchObject({
    R3: { verified: true, contradicted: null, findingId: null },
    R4: { verified: false, contradicted: 'missing', coverage: 'contradicted', why: ['not_met'] }
  })

  // The first revision asked for something else in R4, and for the same in R3.
  approval.state.reviews = 'met'
  expect((await gaps({ show: 'all' })).requirements['R4']).toMatchObject({ verified: true })
  approval.state.revision = 1
  expect((await gaps({ show: 'all' })).requirements).toMatchObject({
    R3: { verified: true },
    R4: { verified: false, coverage: 'result_stale', why: ['text_changed'] }
  })
})

it('gives a requirement one finding that outlives edits its proof does not rest on', async () => {
  const { edit, link, gaps, approval } = await reviewedWorkspace({ reviews: 'missingRun' })
  const { text } = approval.state.revisions[2]!.requirements.find(({ id }) => id === 'R4')!
  const several = [text, text.replaceAll('SC-3', 'SC-31'), text.replaceAll('SC-3', 'SC-32')]
  approval.approve((own, id) => (id === 'R4' ? several.join('\n') : own))
  await link(UNDO_LINES, ONE_FILE)
  const idsOf = async () => {
    const { obligations, requirements } = await gaps()
    return {
      links: obligations.map(({ scenarioId, findingId }) => [scenarioId, findingId]),
      proofs: Object.values(requirements).map(({ findingId }) => findingId)
    }
  }
  const first = await idsOf()
  const ofR4 = first.links.filter(([scenarioId]) => scenarioId?.startsWith('SC-3'))
  expect(ofR4).toHaveLength(3)
  expect(new Set(ofR4.map(([, id]) => id)).size).toBe(3)
  expect(first.proofs).toHaveLength(6)
  expect(new Set(first.proofs).size).toBe(6)
  expect(first.links).toContainEqual(['SC-2', null])

  await edit({ 'src/main/notes/note-drafts.ts': null }, 'missingRun')
  expect(await idsOf()).toEqual(first)
})

it('hands out the pages of one reading, and only while everybody may still read it', async () => {
  const { ask, gaps, approval, host } = await reviewedWorkspace({ reviews: 'missingRun' })
  const many = Array.from(
    { length: 40 },
    (_, at) => `- **SC-${at + 100}: Case ${at}** **Given** a, **when** b, **then** c${at}.`
  ).join('\n')
  approval.approve((text, id) => (id === 'R2' ? many : text))
  const first = await gaps()
  expect(first.obligations).toHaveLength(25)
  expect(Object.keys(first.requirements)).toEqual(['R1', 'R2'])
  const { cursor } = first
  const second = await gaps({ cursor })
  expect(second).toMatchObject({ cursor: null, counts: { links: { unmapped: 45 } } })
  expect(Object.keys(second.requirements)).toEqual(['R2', 'R3', 'R4', 'R5', 'R6'])
  const shown = [...first.obligations, ...second.obligations].map(({ id }) => id)
  expect(new Set(shown).size).toBe(45)
  expect(approval.state.verified).toBe(1)

  expect(await ask({ cursor, show: 'all' })).toMatchObject({
    status: 'stale',
    reason: 'cursor_of_another_question'
  })
  const changed = { status: 'stale', reason: 'answer_changed' }
  expect(await ask({ cursor: `${'0'.repeat(32)}.${'0'.repeat(32)}` })).toMatchObject(changed)
  const { revision } = approval.state
  approval.state.revision = 3
  expect(await ask({ cursor })).toMatchObject(changed)
  approval.state.revision = revision
  expect(await gaps({ cursor })).toEqual(second)
  host.state.granted = false
  await expect(ask({ cursor })).rejects.toThrow('scope_denied')
})

it('cuts the links of one obligation before a page gets too long to hand over', async () => {
  const names = Array.from({ length: 12 }, (_, at) => `step${at}`)
  const path = 'src/steps.ts'
  const files = {
    [path]: names.map((name) => `export function ${name}() {\n  return '${name}'\n}\n`).join('')
  }
  const { propose, gaps } = await reviewedWorkspace({ files })
  for (const symbol of names) {
    const target = { kind: 'range', path, symbol }
    expect(await propose(target, { ...LATER_EDIT, rationale: '説'.repeat(1000) })).toMatchObject({
      status: 'ok'
    })
  }
  const answer = await gaps({ of: R4 })
  expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(40 * 1024)
  const [row] = answer.obligations
  expect(row!.links.length).toBeGreaterThan(0)
  expect(row).toMatchObject({ linksOmitted: names.length - row!.links.length })
})

it('refuses an answer when the approval or the grant changes while the verifier reads', async () => {
  const { ask, approval, host } = await reviewedWorkspace()
  approval.state.whileVerifying = () => {
    approval.state.revision = 2
  }
  expect(await ask()).toMatchObject({ status: 'stale', reason: 'answer_changed' })
  approval.state.whileVerifying = () => {
    host.state.granted = false
  }
  await expect(ask()).rejects.toThrow('scope_denied')
})

it('gives no verdict for a workspace that the verifier did not look at', async () => {
  const { gaps, approval, host } = await reviewedWorkspace()
  for (const [workspaceId, state] of [
    ['worktree:w2', 'other_workspace'],
    [null, 'workspace_gone']
  ] as const) {
    approval.state.workspaceId = workspaceId
    const answer = await gaps()
    expect(answer).toMatchObject({
      verification: { state },
      counts: { requirements: { verified: null, contradicted: null } }
    })
    expect(answer.requirements['R4']).toMatchObject({
      verified: false,
      coverage: 'verification_unavailable',
      why: [],
      evidenceId: null
    })
  }
  approval.state.workspaceId = host.workspaceId
  expect((await gaps()).requirements['R4']).toMatchObject({ verified: true })
})

it('answers for a folder without Git', async () => {
  const { gaps, link } = await reviewedWorkspace({ kind: 'folder' })
  await link(UNDO_LINES, LATER_EDIT)
  expect(inShort(await gaps({ show: 'all' }))['SC-3']).toEqual(['confirmed', '', 'verified'])
})

it('takes the only objective that runs in the workspace, and lets the caller choose one of several', async () => {
  const { tool, approval, host } = await reviewedWorkspace()
  const ask = () => tool('find_verification_gaps', { workspaceId: host.workspaceId })
  const status = {
    status: 'approved' as const,
    revision: 1,
    sourceDigest: null,
    changePending: false,
    sourceChanged: false
  }
  const other = { ...status, objectiveId: 'watcher-2', ended: false } as const
  approval.state.others = [
    { ...other, workspaceId: 'worktree:w2' },
    { ...other, workspaceId: host.workspaceId, ended: true }
  ]
  expect(await ask()).toMatchObject({ status: 'ok', objectiveId: UNDO_OBJECTIVE })
  approval.state.others = [{ ...other, workspaceId: host.workspaceId }]
  expect(await ask()).toMatchObject({
    status: 'refused',
    reason: 'objective_needed',
    objectiveIds: [UNDO_OBJECTIVE, 'watcher-2']
  })
  approval.state.others = []
  approval.state.ended = true
  expect(await ask()).toMatchObject({ status: 'unavailable', reason: 'no_objective' })
})

it('says what is missing and never uses another index for it', async () => {
  const { ask, gaps, before, host } = await reviewedWorkspace()
  const generationId = '0'.repeat(32)
  expect(await ask({ generationId })).toMatchObject({ reason: 'generation_unavailable' })
  expect(await gaps({ generationId: before })).toMatchObject({ generation: { id: before } })
  expect(await gaps({ before: { generationId } })).toMatchObject({
    compared: { status: 'unavailable', reason: 'baseline_unavailable', unlinked: null }
  })
  expect(await ask({ of: { ...R4, requirementId: 'R99' } })).toMatchObject({
    status: 'refused',
    reason: 'requirement_unknown'
  })
  host.state.disk.set(UNDO, 'export {}\n')
  expect(await ask({ requireCurrent: true })).toMatchObject({
    status: 'stale',
    reason: 'workspace_changed'
  })
})
