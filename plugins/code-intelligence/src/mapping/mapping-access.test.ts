import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { UNDO_OBJECTIVE } from '../fixtures/approved-undo-turn'
import {
  LATER_EDIT,
  mappedWorkspace,
  ONE_FILE,
  UNDO_FILE,
  UNDO_LINES
} from '../fixtures/mapped-workspace'
import { MAPPING_FILE } from './mapping-db'

const FORWARD = { objectiveId: UNDO_OBJECTIVE }

function setup(options?: Parameters<typeof mappedWorkspace>[0]) {
  const workspace = mappedWorkspace(options)
  const stored = () => {
    const db = new DatabaseSync(join(workspace.directory, MAPPING_FILE), { readOnly: true })
    onTestFinished(() => db.close())
    return (table: 'mappings' | 'places' | 'events') =>
      db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()?.total
  }
  return { ...workspace, stored }
}

it('says why nothing is approved yet, and never calls that unmapped', async () => {
  const { approval, trace, index, propose } = setup()
  await index()
  for (const [status, reason] of [
    ['not-tracked', 'not_tracked'],
    ['awaiting-approval', 'awaiting_approval'],
    ['unsupported', 'unsupported'],
    ['unreadable', 'unreadable']
  ] as const) {
    approval.state.status = status
    expect(await trace(FORWARD)).toMatchObject({ status: 'unavailable', reason })
    expect(await trace()).toMatchObject({ objectives: [{ status, revision: null }] })
    // The scenario is in a file of the workspace, but nobody approved it.
    expect(await propose(UNDO_LINES, ONE_FILE)).toMatchObject({
      status: 'refused',
      reason: 'not_approved',
      objectiveStatus: reason
    })
  }
  approval.state.running = false
  expect(await trace()).toMatchObject({ reason: 'requirements_unavailable' })
  expect(await trace(FORWARD)).toMatchObject({ reason: 'requirements_unavailable' })
  expect(await trace(UNDO_FILE)).toMatchObject({ reason: 'requirements_unavailable' })
})

it('refuses what the approval or the index does not hold', async () => {
  const { index, propose, trace } = setup()
  await index()
  const other = { kind: 'range', path: UNDO_FILE.path, lines: { start: 1, end: 1 } }
  const answers = [
    await propose(UNDO_LINES, { ...ONE_FILE, approvalRevision: 2 }),
    await propose(UNDO_LINES, { ...ONE_FILE, requirementId: 'R99' }),
    await propose(UNDO_LINES, { ...ONE_FILE, scenarioId: 'SC-99' }),
    await propose(UNDO_LINES, { ...ONE_FILE, replaces: '0'.repeat(32) }),
    await propose({ kind: 'step', start: UNDO_FILE, stepId: '0'.repeat(32) }, ONE_FILE),
    await propose({ ...UNDO_LINES, path: 'src/gone.ts' }, ONE_FILE),
    await propose(other, ONE_FILE)
  ]
  expect(answers.map(({ status, reason }) => [status, reason])).toEqual([
    ['refused', 'approval_changed'],
    ['refused', 'requirement_unknown'],
    ['refused', 'scenario_unknown'],
    ['refused', 'gap_unknown'],
    ['refused', 'step_not_found'],
    ['refused', 'place_not_indexed'],
    ['refused', 'step_outside_function']
  ])
  expect(await trace({ linkId: '0'.repeat(32) })).toMatchObject({ reason: 'link_unknown' })
})

it('answers the same for an objective that is unknown and one that is not granted', async () => {
  const { index, trace, propose, host, link } = setup()
  await index()
  await link(UNDO_LINES, ONE_FILE)
  await expect(trace({ objectiveId: 'watcher-2' })).rejects.toThrow('scope_denied')
  await expect(propose(UNDO_LINES, { ...ONE_FILE, objectiveId: 'watcher-2' })).rejects.toThrow(
    'scope_denied'
  )
  await expect(trace(FORWARD, { workspaceId: 'worktree:w2' })).rejects.toThrow('scope_denied')
  host.state.granted = false
  await expect(trace(FORWARD)).rejects.toThrow('scope_denied')
})

it('takes a decision only from a panel that the host vouches for', async () => {
  const { index, propose, changedLink, host, directory, panel, trace } = setup()
  await index()
  const expects = { rule: 'once', environments: ['ci'], steps: 'traces/steps.json' }
  const { mappingId, revision, linkId } = changedLink(
    await propose(UNDO_LINES, { ...ONE_FILE, expects })
  )
  const generationId = await index()
  const confirm = { change: { action: 'confirm', mappingId, revision, generationId } }
  const base = panel().context()
  for (const kind of ['desktop', 'paired-device', 'local-cli', 'plugin'] as const) {
    const { invocation } = host.context(directory, kind)
    await expect(panel().ask('explorer.mapping', confirm, { ...base, invocation })).rejects.toThrow(
      'scope_denied'
    )
  }
  expect(await trace({ linkId })).toMatchObject({
    versions: [{ status: 'proposed', revision: 1, expects }]
  })

  expect(await panel('paired-device').ask('explorer.mapping', confirm)).toMatchObject({
    link: {
      status: 'confirmed',
      proposer: 'agent',
      decidedOn: 'paired-device',
      revision: 2,
      expects
    }
  })
  // Somebody else decided since this window read the link.
  expect(await panel().ask('explorer.mapping', confirm)).toMatchObject({
    status: 'refused',
    reason: 'mapping_changed'
  })
})

it('keeps a rejected link closed to agents and open to a person', async () => {
  const workspace = setup()
  const { index, link, propose, proposal, reject, panel, changedLink, linksOf, standing, stepTo } =
    workspace
  await index()
  await reject(changedLink(await propose(UNDO_LINES, ONE_FILE)), 'It only covers one file.')
  expect(await standing()).toMatchObject({ 'SC-2': 'unmapped' })
  expect(await linksOf('SC-2')).toMatchObject([
    { status: 'rejected', rejectionReason: 'It only covers one file.' }
  ])
  expect(await propose(UNDO_LINES, ONE_FILE)).toMatchObject({ reason: 'rejected_before' })
  const start = await stepTo(UNDO_FILE, UNDO_FILE.symbol)
  expect(await propose(start, ONE_FILE)).toMatchObject({ reason: 'rejected_before' })
  const { linkId: replaces } = await link({ kind: 'missing' }, ONE_FILE)
  expect(await propose(UNDO_LINES, { ...ONE_FILE, replaces })).toMatchObject({
    reason: 'rejected_before'
  })
  const again = { change: { action: 'propose', link: proposal(UNDO_LINES, ONE_FILE) } }
  expect(await panel().ask('explorer.mapping', again)).toMatchObject({
    created: true,
    link: { status: 'proposed', proposer: 'desktop', rejectionReason: null }
  })
})

it('stores nothing when the approval or the grant changed on the way', async () => {
  const { index, propose, approval, host, stored } = setup()
  await index()
  const count = stored()
  let reads = 0
  const atSecondRead = (change: () => void) => {
    reads = 0
    approval.state.beforeRead = () => {
      reads += 1
      if (reads === 2) {
        change()
      }
    }
  }
  atSecondRead(() => (approval.state.revision = 3))
  expect(await propose(UNDO_LINES, ONE_FILE)).toMatchObject({ reason: 'approval_changed' })
  approval.state.revision = 1
  atSecondRead(() => (host.state.granted = false))
  await expect(propose(UNDO_LINES, ONE_FILE)).rejects.toThrow('scope_denied')
  expect(count('mappings')).toBe(0)
})

it('keeps decisions while a project is detached and deletes them with its grant', async () => {
  const { index, link, host, trace, standing, stored } = setup({ kind: 'folder' })
  await index()
  await link(UNDO_LINES, ONE_FILE)
  host.state.detached = true
  await expect(trace(FORWARD)).rejects.toThrow('scope_denied')
  host.state.detached = false
  await index()
  expect(await standing()).toMatchObject({ 'SC-2': 'confirmed' })

  host.state.granted = false
  await expect(trace(FORWARD)).rejects.toThrow('scope_denied')
  const count = stored()
  expect([count('mappings'), count('places'), count('events')]).toEqual([0, 0, 0])
})

it('lets a person clear a link whose worktree is gone, and shows it to nobody else', async () => {
  const { index, propose, changedLink, panel, stored } = setup()
  await index()
  const { mappingId, revision } = changedLink(await propose(UNDO_LINES, ONE_FILE))
  const base = panel().context()
  const removed = {
    ...base,
    projects: { catalog: async () => ({ ...(await base.projects.catalog()), worktrees: [] }) }
  }
  const { ask } = panel()
  const read = { workspaceId: 'worktree:w1', of: FORWARD }
  await expect(ask('explorer.requirements', read, removed)).rejects.toThrow('scope_denied')
  const reject = { change: { action: 'reject', mappingId, revision } }
  expect(await ask('explorer.mapping', reject, removed)).toMatchObject({
    status: 'ok',
    revision: 2
  })
  expect(stored()('events')).toBe(2)
})

it('reads the rest of a list from the revision that the list began with', async () => {
  const { index, trace, approval } = setup()
  await index()
  const many = Array.from(
    { length: 30 },
    (_, at) => `- **SC-${at + 100}: Case ${at}** **Given** a, **when** b, **then** c${at}.`
  ).join('\n')
  const revision = approval.approve((text, id) => (id === 'R2' ? many : text))
  const first = await trace(FORWARD)
  expect(first).toMatchObject({ approvalRevision: revision, current: true })
  expect(first.obligations).toHaveLength(25)
  approval.state.revision = 3
  const rest = await trace(FORWARD, { cursor: first.cursor })
  expect(rest).toMatchObject({ approvalRevision: revision, current: false, cursor: null })
  expect(rest.obligations).toHaveLength(10)
})

it('leaves host paths out of what a paired device reads', async () => {
  const { index, proposal, panel, host } = setup()
  await index()
  const phone = panel('paired-device')
  const words = { ...proposal(UNDO_LINES, ONE_FILE), rationale: 'See /Users/me/work/notes.txt' }
  await phone.ask('explorer.mapping', { change: { action: 'propose', link: words } })
  const read = { workspaceId: host.workspaceId, of: { ...FORWARD, scenarioId: 'SC-2' } }
  const shown = await phone.ask('explorer.requirements', read)
  expect(shown).toMatchObject({
    generation: { source: { workspaceId: expect.stringMatching(/^worktree:[a-f0-9]{32}\/w1$/) } },
    obligations: [{ links: [{ rationale: 'See [redacted-path]', proposer: 'paired-device' }] }]
  })
})

it('keeps what people wrote out of errors and logs when the links are damaged', async () => {
  const { index, propose, directory, trace } = setup()
  await index()
  const marker = 'private-marker-7'
  await propose(UNDO_LINES, { ...ONE_FILE, rationale: marker })
  const db = new DatabaseSync(join(directory, MAPPING_FILE))
  onTestFinished(() => db.close())
  db.prepare('UPDATE mappings SET targets = ?').run(`{"${marker}": `)
  const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {})
  )
  onTestFinished(() => logged.forEach((spy) => spy.mockRestore()))

  // What was approved is still shown, and it is not called unmapped.
  const forward = await trace(FORWARD)
  expect(forward).toMatchObject({ counts: { unavailable: 6, unmapped: 0 } })
  const answers = [
    forward,
    await trace(UNDO_FILE),
    await propose(UNDO_LINES, { ...LATER_EDIT, rationale: marker })
  ]
  expect(answers.slice(1)).toMatchObject([
    { status: 'unavailable', reason: 'mappings_unavailable' },
    { status: 'unavailable', reason: 'mappings_unavailable' }
  ])
  expect(JSON.stringify(answers)).not.toContain(marker)
  expect(logged.flatMap((spy) => spy.mock.calls)).toEqual([])
})
