import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import type {
  RecoveryItem,
  RecoveryOutcome,
  RecoveryState
} from '@quirky/plugin-sdk/recovery-state'
import { expect, it } from 'vitest'
import { z } from 'zod'
import type { PluginCaller } from '../../../src/shared/plugins/plugin-host-protocol'
import { GIT_PROJECT, recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  advanceStage,
  createPipeline,
  gatedOneOff,
  LOCAL_WORKTREE,
  onlyCard,
  onlyDecision,
  onlyRun,
  REMOTE_OWNER,
  runBackgroundWork,
  startOneOff
} from './plugin-work-routes'
import { countWork } from './work-counters'

const openHost = recoveryHosts()
const projectKey = GIT_PROJECT
const DESKTOP: PluginCaller = { kind: 'desktop', subject: 'owner' }
const PHONE = REMOTE_OWNER.caller
const CLI = LOCAL_WORKTREE.caller
const SCOPE_GET = 'quirky.pipelines requests.send scope.get'
const STOP = 'quirky.workstreams sessions.stop'

// SAFETY: the shared contract types what the worker sends; these tests are about its values.
const recoveryState = z.custom<RecoveryState>(
  (value) => typeof value === 'object' && value !== null
)
const outcome = z.custom<RecoveryOutcome>((value) => typeof value === 'object' && value !== null)

const runIdOf = (host: PluginRecoveryHost) => onlyRun(host, projectKey).runId

async function look(host: PluginRecoveryHost, caller = DESKTOP): Promise<RecoveryState> {
  const read = await host.invoke(
    'pipelines',
    'panel.read',
    { projectKey, view: 'run-recovery', runId: runIdOf(host) },
    caller
  )
  return z.object({ recovery: recoveryState }).parse(read).recovery
}

async function callTool(host: PluginRecoveryHost, name: string, input: object, caller = CLI) {
  const { value } = z
    .object({ ok: z.literal(true), value: z.unknown() })
    .parse(
      await host.invoke(
        'pipelines',
        'tools.dispatch',
        { method: 'call', projectKey, name, input },
        caller
      )
    )
  return value
}

type Press = {
  item: RecoveryItem
  action?: 'reconcile' | 'cancel' | 'retry'
  caller?: PluginCaller
  /** A command line on a paired computer, which the host sees as that paired device. */
  viaTool?: boolean
}

async function press(
  host: PluginRecoveryHost,
  { item, action = 'reconcile', caller, viaTool = caller?.kind === 'local-cli' }: Press
) {
  const payload = { runId: runIdOf(host), itemId: item.id, version: item.version, action }
  return outcome.parse(
    viaTool
      ? await callTool(host, 'runs_recover', payload, caller)
      : await host.invoke(
          'pipelines',
          'panel.action',
          { projectKey, action: 'run.recover', payload },
          caller
        )
  )
}

async function onlyItem(host: PluginRecoveryHost, caller = DESKTOP): Promise<RecoveryItem> {
  const { items } = await look(host, caller)
  const [item, extra] = items
  if (!item || extra) {
    throw new Error(`Expected one item, got ${JSON.stringify(items)}`)
  }
  return item
}

/** What the desktop, the phone and `runs_get` each say, without what differs by who asks. */
async function everySurface(host: PluginRecoveryHost) {
  const { recovery } = z
    .object({ recovery: recoveryState })
    .parse(await callTool(host, 'runs_get', { runId: runIdOf(host) }))
  const states = [await look(host), await look(host, PHONE), recovery]
  return states.map(({ asOf: _asOf, items, ...state }) => ({
    ...state,
    items: items.map(({ actions: _actions, ...item }) => item)
  }))
}

async function expectSameEverywhere(host: PluginRecoveryHost, state: object): Promise<void> {
  const [desktop, phone, cli] = await everySurface(host)
  expect(desktop).toMatchObject(state)
  expect(phone).toEqual(forPairedDevice(desktop))
  expect(cli).toEqual(desktop)
}

/** An agent is running, and Quirky never heard that it started. */
async function lostLaunch(): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createPipeline(host, projectKey)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await startOneOff(host, LOCAL_WORKTREE, 'start-1')
  await lost
  return host
}

const launches = (host: PluginRecoveryHost) => countWork(host, projectKey).launchRequests

it('lets two devices press at once, and asks for the agent once', async () => {
  const host = await lostLaunch()
  await expectSameEverywhere(host, {
    conversation: { state: 'unconfirmed' },
    items: [{ cause: 'launch_unconfirmed', uncertainty: 'outcome-unknown' }]
  })
  const before = launches(host)
  const [seenHere, seenOnPhone] = [await onlyItem(host), await onlyItem(host, PHONE)]
  host.agents.deliverLaunchEvidence()

  const answers = await Promise.all([
    press(host, { item: seenHere }),
    press(host, { item: seenOnPhone, caller: PHONE })
  ])

  expect(answers.filter(({ status }) => status === 'applied')).toHaveLength(1)
  const refused = answers.find(({ status }) => status === 'refused')
  expect(['in-progress', 'stale-revision', 'stale-occurrence']).toContain(refused?.reason)
  expect(countWork(host, projectKey)).toMatchObject({
    launchRequests: before + 1,
    sessionsStarted: 1,
    sessionsBoundToRuns: 1
  })
  await expectSameEverywhere(host, { conversation: { state: 'bound' }, items: [] })
  expect(host.alerts).toEqual([])
})

it('refuses a control read before background recovery finished, and changes nothing', async () => {
  const host = await lostLaunch()
  const item = await onlyItem(host)
  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)
  const settled = countWork(host, projectKey)

  for (const caller of [DESKTOP, PHONE, CLI]) {
    expect(await press(host, { item, caller })).toMatchObject({
      status: 'refused',
      reason: 'stale-occurrence',
      text: 'This has already changed. Showing the current state.',
      recovery: { items: [], conversation: { state: 'bound' } }
    })
  }
  expect(countWork(host, projectKey)).toEqual(settled)
  expect(host.ledger.snapshot()).toEqual([])
  await expectSameEverywhere(host, { items: [] })
})

it('refuses a press that recovery overtakes while the workstream is asked', async () => {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  const item = await onlyItem(host)
  expect(item).toMatchObject({
    cause: 'question_open',
    decisionId: onlyDecision(host, projectKey).id
  })
  expect(host.ledger.snapshot()).toHaveLength(1)
  const held = host.boundaries.hold(`${SCOPE_GET} requested`)
  const pressed = press(host, { item })
  await held.reached
  await host.answer(onlyCard(host, projectKey), 'approve', 'phone')
  host.advance(61_000)
  await host.runJob('workstreams')
  await callTool(host, 'runs_get', { runId: runIdOf(host) })
  const moved = onlyRun(host, projectKey)
  held.release()

  expect(await pressed).toMatchObject({ status: 'refused', reason: 'stale-occurrence' })
  expect(onlyRun(host, projectKey)).toEqual(moved)
  expect(host.ledger.snapshot().filter(({ state }) => state !== 'settled')).toEqual([])
})

it('sends one card, however often its lost question is reconciled', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey)
  await startOneOff(host, LOCAL_WORKTREE, 'start-1')
  const lost = host.boundaries.arm(
    'quirky.pipelines requests.send scope.requestDecision answered',
    'reply'
  )
  await advanceStage(host, LOCAL_WORKTREE, runIdOf(host), 'work').catch(() => undefined)
  await lost
  const item = await onlyItem(host)
  expect(item).toMatchObject({ cause: 'question_sending', uncertainty: 'none' })

  expect(await press(host, { item, caller: PHONE })).toMatchObject({
    status: 'applied',
    recovery: { items: [{ id: item.id, cause: 'question_open' }] }
  })
  expect(await press(host, { item })).toMatchObject({ reason: 'stale-revision' })
  const asked = await onlyItem(host)
  expect(await press(host, { item: asked })).toMatchObject({ reason: 'recently-tried' })
  host.advance(31_000)
  expect(await press(host, { item: asked, caller: CLI })).toMatchObject({ status: 'applied' })

  expect(host.ledger.snapshot()).toHaveLength(1)
  expect(host.alerts).toHaveLength(1)
})

it('lets a person retry a check the host cut off, and nobody else', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey)
  await startOneOff(host, LOCAL_WORKTREE, 'start-1')
  const beforeCheck = host.boundaries.hold(`${SCOPE_GET} answered`)
  const advancing = expect(
    advanceStage(host, LOCAL_WORKTREE, runIdOf(host), 'work')
  ).rejects.toThrow('worker')
  await beforeCheck.reached
  const lost = host.boundaries.arm(`${SCOPE_GET} requested`, 'host')
  beforeCheck.release()
  await lost
  host.restart()
  await advancing
  const item = await onlyItem(host)
  expect(item).toMatchObject({ cause: 'check_interrupted', uncertainty: 'outcome-unknown' })
  const before = onlyRun(host, projectKey)

  for (const refused of [
    { action: 'retry', caller: CLI },
    { action: 'retry', caller: PHONE, viaTool: true },
    { action: 'cancel', caller: PHONE }
  ] as const) {
    expect(await press(host, { item, ...refused })).toMatchObject({
      status: 'refused',
      reason: 'not-permitted'
    })
  }
  const seenByPairedTool = z
    .object({ recovery: recoveryState })
    .parse(await callTool(host, 'runs_get', { runId: before.runId }, PHONE)).recovery
  expect(seenByPairedTool.items[0]?.actions).toMatchObject([
    { action: 'inspect', available: true },
    { action: 'reconcile', reason: 'nothing-to-check' },
    { action: 'cancel', available: true, reason: 'use-runs-stop' },
    { action: 'retry', available: false, reason: 'person-only' }
  ])
  const avatar: PluginCaller = { kind: 'avatar', subject: 'avatar' }
  await expect(callTool(host, 'runs_recover', {}, avatar)).rejects.toThrow('scope_denied')
  const { recovery } = z
    .object({ recovery: recoveryState })
    .parse(await callTool(host, 'runs_get', { runId: before.runId }, avatar))
  expect(recovery.items[0]?.actions.filter(({ available }) => available)).toEqual([
    { action: 'inspect', available: true }
  ])
  expect(onlyRun(host, projectKey)).toEqual(before)

  expect(await press(host, { item, action: 'retry', caller: PHONE })).toMatchObject({
    status: 'applied',
    recovery: { items: [{ cause: 'question_open' }] }
  })
  expect(countWork(host, projectKey)).toMatchObject({ sessionsStarted: 1 })
})

it('sends nothing when the workstream cannot be reached', async () => {
  const host = await lostLaunch()
  const item = await onlyItem(host)
  const before = countWork(host, projectKey)
  host.intercepts.set(SCOPE_GET, () => {
    throw new Error('peer_offline')
  })

  expect(await press(host, { item })).toMatchObject({
    status: 'refused',
    reason: 'owner-unreachable',
    recovery: { items: [{ id: item.id, version: item.version }] }
  })
  expect(countWork(host, projectKey)).toEqual(before)
})

it('says evidence is out of reach once access to the workstream is taken away', async () => {
  const host = await openHost()
  await gatedOneOff(host)
  await host.grant('workstreams', [])

  expect(await onlyItem(host)).toMatchObject({
    cause: 'question_unreadable',
    evidence: [{ kind: 'question', state: 'inaccessible' }]
  })
})

it('stops only the run its reader saw, and frees a workspace that is still held', async () => {
  const host = await openHost()
  await gatedOneOff(host)
  const { revision } = await look(host)
  const stop = (expectedRevision: number) =>
    host.invoke('pipelines', 'panel.action', {
      projectKey,
      action: 'oneOff.stop',
      payload: { runId: runIdOf(host), expectedRevision }
    })
  await expect(stop(revision - 1)).rejects.toThrow('stale_run_revision')
  expect(onlyRun(host, projectKey).status).toBe('running')

  host.intercepts.set(STOP, () => {
    throw new Error('peer_offline')
  })
  await stop(revision)
  const item = await onlyItem(host)
  expect(item).toMatchObject({ cause: 'workspace_release_pending', scope: { held: true } })
  host.intercepts.delete(STOP)

  expect(await press(host, { item, caller: CLI })).toMatchObject({
    status: 'applied',
    recovery: { status: 'stopped', items: [] }
  })
})
