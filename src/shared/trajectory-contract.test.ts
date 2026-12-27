import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import {
  createMemoryTrajectory,
  isTrajectoryIdentifier,
  negotiateTrajectory,
  projectTrajectory,
  readTrajectoryEvent,
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES,
  type TrajectoryEvent,
  type TrajectoryHistoryPage,
  type TrajectoryHistoryReader
} from '../packages/plugin-sdk/trajectory'
import {
  TRAJECTORY_READ_CASES,
  TRAJECTORY_SCENARIOS
} from '../packages/plugin-sdk/trajectory-fixtures'

const [parallel, , , , recovered] = TRAJECTORY_SCENARIOS
const [launch] = parallel.deliveries
const project = { project: launch.scope.project, host: launch.scope.host }

function pageOf(page: TrajectoryHistoryPage) {
  if (page.status !== 'page') {
    throw new Error(`Expected a page, got ${page.reason}`)
  }
  return page
}

async function readAll(history: TrajectoryHistoryReader, limit: number, scope = project) {
  const events: TrajectoryEvent[] = []
  let cursor: string | null = null
  let more = true
  while (more) {
    const page = pageOf(await history.read({ ...scope, cursor, limit }))
    events.push(...page.events)
    cursor = page.cursor
    more = page.more
  }
  return events
}

const statuses = (receipts: { status: string }[]) => receipts.map(({ status }) => status)

function numbered(sequence: number, event = launch): TrajectoryEvent {
  return { ...event, id: `event-${sequence}`, source: { ...event.source, sequence } }
}

function delivered(id: string): TrajectoryEvent {
  const event = recovered.deliveries.find((delivery) => delivery.id === id)
  if (!event) {
    throw new Error(`No delivery ${id}`)
  }
  return event
}

describe('trajectory scenarios', () => {
  it.each(TRAJECTORY_SCENARIOS)(
    'round-trips $name through the in-memory adapter',
    async ({ deliveries, receipts, graph }) => {
      const memory = createMemoryTrajectory()

      expect(statuses(await memory.accept(JSON.parse(JSON.stringify(deliveries))))).toEqual(
        receipts
      )
      const history = await readAll(memory.history, 3)
      expect(history).toEqual(
        deliveries.filter(
          ({ id, revision }, index) =>
            receipts[index] !== 'duplicate' &&
            !deliveries.some((later) => later.id === id && later.revision > revision)
        )
      )
      expect(projectTrajectory(history)).toEqual(graph)
      expect(await memory.coverage()).toMatchObject({ rejected: 0, missing: [], untracked: 0 })
    }
  )

  it.each(TRAJECTORY_SCENARIOS)(
    'gives the same graph for $name in any delivery order',
    async ({ deliveries, graph }) => {
      const orders = [
        deliveries.toReversed(),
        [...deliveries.slice(4), ...deliveries.slice(0, 4), ...deliveries],
        deliveries.toSorted((left, right) => (left.span < right.span ? 1 : -1))
      ]
      for (const order of orders) {
        const memory = createMemoryTrajectory()
        await memory.accept(order)
        expect(projectTrajectory(await readAll(memory.history, 256))).toEqual(graph)
      }
    }
  )
})

describe('readTrajectoryEvent', () => {
  it.each(TRAJECTORY_READ_CASES)('answers $status for $name', ({ value, status, reason }) => {
    const read = readTrajectoryEvent(value)

    expect(read.status).toBe(status)
    expect(read.status === 'read' ? null : read.reason).toBe(reason)
  })

  it('keeps an event whose recovery version is newer and says what it could not read', () => {
    const read = readTrajectoryEvent({ ...launch, recovery: { version: 2, lease: 'secret' } })

    expect(read).toEqual({
      status: 'read',
      event: { ...launch, recovery: { unknown: 'unsupported_recovery_version' } }
    })
    expect(
      read.status === 'read' && projectTrajectory([read.event]).attempts[0].gaps
    ).toContainEqual({ reason: 'unsupported_recovery', node: 'launch:launch' })
  })
})

it('keeps an event whose context version is newer without what it could not read', () => {
  const read = readTrajectoryEvent({ ...launch, context: { version: 2, prompt: 'secret' } })

  expect(read).toEqual({
    status: 'read',
    event: { ...launch, context: { unknown: 'unsupported_context_version' } }
  })
})

describe('isTrajectoryIdentifier', () => {
  it.each([
    ['refresh-catalog', true],
    ['repo:a_b.1-c', true],
    ['repo:a@1', false],
    ['x'.repeat(128), true],
    ['x'.repeat(129), false],
    ['src/app.ts', false],
    ['two words', false],
    ['', false],
    [7, false]
  ])('answers for %j', (value, expected) => {
    expect(isTrajectoryIdentifier(value)).toBe(expected)
  })
})

describe('projectTrajectory', () => {
  it('reports two different endings as a conflict instead of choosing one', () => {
    const readEnd = parallel.deliveries.find(({ id }) => id === 'read-end')
    const events = [...parallel.deliveries, { ...readEnd, id: 'read-end-2', outcome: 'success' }]
    const accepted = events.flatMap((event) => {
      const read = readTrajectoryEvent(event)
      return read.status === 'read' ? [read.event] : []
    })

    expect(projectTrajectory(accepted).attempts[0].nodes).toContainEqual(
      expect.objectContaining({ id: 'tool:read', outcome: { unknown: 'conflicting_outcomes' } })
    )
  })

  it('calls an ending conflicted when two contents share its revision or withdraw each other', () => {
    const [cutOff, receipt] = ['deploy-cut-off', 'deploy-receipt'].map(delivered)
    const withdraws = (event: TrajectoryEvent, id: string): TrajectoryEvent => ({
      ...event,
      recovery: { version: 1, reconciliation: { supersedes: [id], receipt: null } }
    })
    const contradictions = [
      [cutOff, { ...receipt, id: cutOff.id }],
      [{ ...receipt, id: cutOff.id }, cutOff],
      [withdraws(cutOff, receipt.id), withdraws(receipt, cutOff.id)]
    ]

    for (const events of contradictions) {
      expect(projectTrajectory(events).attempts[0].nodes[0].outcome).toEqual({
        unknown: 'conflicting_outcomes'
      })
    }
  })

  it('keeps a replay out of the bill when its recovery version is newer', () => {
    const read = readTrajectoryEvent({
      ...delivered('usage-replayed'),
      recovery: { version: 2, operation: 'later' }
    })
    if (read.status !== 'read') {
      throw new Error(`Expected an event, got ${read.reason}`)
    }

    expect(projectTrajectory([delivered('usage'), read.event]).attempts[0].nodes).toMatchObject([
      { charge: 'new', events: ['usage'], replays: ['usage-replayed'] }
    ])
  })

  it('names the lost ending when only its replay arrived', () => {
    const events = ['deploy-start', 'deploy-replayed'].map(delivered)

    expect(projectTrajectory(events).attempts[0].gaps).toContainEqual({
      reason: 'missing_original',
      node: 'tool:deploy'
    })
  })

  it('leaves a replayed result without its original marked as one, with no execution', () => {
    const replay = recovered.deliveries.filter(({ id }) => id === 'deploy-replayed')
    const { attempts, operations } = projectTrajectory(replay)

    expect(operations[0]).toMatchObject({ executions: [], replays: ['deploy-replayed'] })
    expect(attempts[0].gaps).toContainEqual({ reason: 'missing_original', node: 'tool:deploy' })
  })

  it('stops contradictory parents from forming a loop', () => {
    const [first, second] = [numbered(1), numbered(2)]
    const { nodes } = projectTrajectory([
      { ...first, span: 'a', parentSpan: 'b' },
      { ...second, span: 'b', parentSpan: 'a' }
    ]).attempts[0]

    expect(nodes.map(({ parent }) => parent)).toEqual([
      { unknown: 'cyclic_parent' },
      { unknown: 'cyclic_parent' }
    ])
  })
})

describe('createMemoryTrajectory', () => {
  it('counts what it could not read and names the lost sequences', async () => {
    const memory = createMemoryTrajectory()
    const receipts = await memory.accept([
      numbered(2),
      { ...numbered(3), version: 2, type: 'later' },
      { ...numbered(4), prompt: 'secret' },
      numbered(7),
      numbered(6)
    ])

    expect(statuses(receipts)).toEqual(['accepted', 'skipped', 'rejected', 'accepted', 'accepted'])
    expect(await memory.coverage()).toMatchObject({
      held: 3,
      skipped: 1,
      rejected: 1,
      missing: [
        { epoch: 'epoch-1', from: 1, to: 1 },
        { epoch: 'epoch-1', from: 4, to: 5 }
      ]
    })
  })

  it('bounds a batch and the events it holds, but still takes a correction', async () => {
    const memory = createMemoryTrajectory({ maxEvents: 2 })
    const oversized = Array.from({ length: TRAJECTORY_BATCH_LIMIT + 1 }, () => numbered(1))

    expect((await memory.accept(oversized)).at(-1)).toMatchObject({ reason: 'batch_limit' })
    const receipts = await memory.accept([
      numbered(2),
      numbered(3),
      { ...numbered(4), id: 'event-1', revision: 2 }
    ])
    expect(receipts).toMatchObject([
      { status: 'accepted' },
      { status: 'dropped', reason: 'capacity' },
      { status: 'revised' }
    ])
    expect(await memory.coverage()).toMatchObject({ held: 2, dropped: 1 })
  })

  it('keeps the first of two contents sent under one revision', async () => {
    const memory = createMemoryTrajectory()
    const receipts = await memory.accept([launch, { ...launch, agent: 'other-agent' }])

    expect(receipts[1]).toMatchObject({ status: 'rejected', reason: 'revision_conflict' })
    expect(await readAll(memory.history, 10)).toEqual([launch])
  })

  it('continues from an end-of-history cursor and reads a late correction', async () => {
    const memory = createMemoryTrajectory()
    const empty = pageOf(await memory.history.read(project))
    await memory.accept([numbered(1), numbered(2)])
    const all = pageOf(await memory.history.read({ ...project, cursor: empty.cursor }))
    const corrected = { ...numbered(3), id: 'event-1', revision: 2 }
    await memory.accept([corrected])

    expect(all).toMatchObject({ more: false, events: [{ id: 'event-1' }, { id: 'event-2' }] })
    expect(await memory.history.read({ ...project, cursor: all.cursor })).toMatchObject({
      events: [corrected],
      more: false
    })
    const restarted = createMemoryTrajectory()
    await restarted.accept([numbered(1), numbered(2), numbered(3)])
    expect(await restarted.history.read({ ...project, cursor: all.cursor })).toMatchObject({
      status: 'reset'
    })
  })

  it('pages every committed event to a slow reader and still names the hole', async () => {
    const memory = createMemoryTrajectory()
    await memory.accept([numbered(1), numbered(3), numbered(4)])
    const seen: string[] = []
    let cursor: string | null = null
    for (;;) {
      const page = pageOf(await memory.history.read({ ...project, cursor, limit: 1 }))
      seen.push(...page.events.map(({ id }) => id))
      cursor = page.cursor
      if (!page.more) {
        break
      }
    }
    expect(seen).toEqual(['event-1', 'event-3', 'event-4'])
    expect(await memory.coverage()).toMatchObject({
      missing: [{ epoch: 'epoch-1', from: 2, to: 2 }]
    })
    expect(pageOf(await memory.history.read({ ...project, cursor })).events).toEqual([])
  })

  it('refuses a foreign purge and answers a foreign project empty, not with data', async () => {
    const memory = createMemoryTrajectory()
    await memory.accept([numbered(1)])
    expect(
      await memory.purge({ project: 'elsewhere', host: launch.scope.host, run: null })
    ).toEqual({ purged: 0 })
    expect(
      await memory.purge({ project: launch.scope.project, host: 'elsewhere', run: null })
    ).toEqual({ purged: 0 })
    expect(await memory.coverage()).toMatchObject({ held: 1 })
    expect(
      await memory.history.read({ project: 'elsewhere', host: launch.scope.host })
    ).toMatchObject({ status: 'page', events: [], more: false })
  })

  it('keeps projects that share event IDs apart', async () => {
    const memory = createMemoryTrajectory()
    const other = { ...launch, scope: { ...launch.scope, project: 'project-other' } }

    expect(statuses(await memory.accept([launch, other]))).toEqual(['accepted', 'accepted'])
    expect(await readAll(memory.history, 10)).toEqual([launch])
  })
})

describe('purge', () => {
  it('forgets one run, keeps the others and lets readers go on', async () => {
    const memory = createMemoryTrajectory()
    const other = { ...numbered(2), scope: { ...launch.scope, run: 'other' } }
    const elsewhere = { ...numbered(3), scope: { ...launch.scope, project: 'elsewhere' } }
    await memory.accept([numbered(1), other, elsewhere])
    const { cursor } = pageOf(await memory.history.read(project))

    expect(await memory.purge({ ...project, run: launch.scope.run })).toEqual({ purged: 1 })
    expect(await readAll(memory.history, 10)).toEqual([other])
    expect(await memory.purge({ ...project, run: null })).toEqual({ purged: 1 })
    expect(await readAll(memory.history, 10)).toEqual([])
    expect(await memory.coverage()).toMatchObject({ held: 1 })

    expect(statuses(await memory.accept([numbered(1)]))).toEqual(['accepted'])
    expect(pageOf(await memory.history.read({ ...project, cursor })).events).toEqual([numbered(1)])
  })
})

describe('negotiateTrajectory', () => {
  it('picks the highest shared versions and names what is never reported', () => {
    const newer = {
      eventVersions: [1, 2],
      recoveryVersions: [2],
      types: ['tool', 'usage', 'tool-stream'],
      history: false,
      added: true
    }

    const agreement = negotiateTrajectory(newer, TRAJECTORY_CAPABILITIES)
    expect(agreement).toMatchObject({
      eventVersion: 1,
      recoveryVersion: null,
      contextVersion: null,
      types: ['usage', 'tool'],
      history: false
    })
    expect(agreement.unreported).toContain('check')
  })

  it('agrees to nothing with an older peer that sends no capabilities', () => {
    expect(negotiateTrajectory(undefined, TRAJECTORY_CAPABILITIES)).toEqual({
      eventVersion: null,
      recoveryVersion: null,
      contextVersion: null,
      types: [],
      unreported: TRAJECTORY_CAPABILITIES.types,
      history: false
    })
  })
})

it('runs without Node, Pi, a database or any other package', async () => {
  // Neutral resolution fails on a Node built-in, and the empty context has no globals to lean on.
  const { outputFiles, metafile } = await build({
    entryPoints: ['src/packages/plugin-sdk/trajectory.js'],
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    globalName: 'trajectory',
    metafile: true,
    write: false
  })
  const foreign = Object.keys(metafile.inputs).filter(
    (path) => !path.startsWith('src/packages/plugin-sdk/')
  )
  const statusesOutside: unknown = await runInNewContext(
    `${outputFiles[0].text}; trajectory.createMemoryTrajectory().accept(${JSON.stringify(
      recovered.deliveries
    )}).then((receipts) => receipts.map(({ status }) => status).join())`
  )

  expect(foreign).toEqual([])
  expect(statusesOutside).toBe(recovered.receipts.join())
})
