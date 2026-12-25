import { createHash } from 'node:crypto'
import {
  asSavedData,
  type HandoffManifest,
  type HandoffResourceRef
} from '@quirky/plugin-sdk/handoff'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { EvidenceLedger } from '../../../plugins/pipelines/src/replay/evidence-ledger'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { INPUT } from '../../../src/main/fork-loops/loop-service.test-support'
import { saveExactCopy } from './exact-copy'
import { GIT_WORKTREE, recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  createPipeline,
  LOCAL_WORKTREE,
  onlyRun,
  onlyWorkstream,
  PIPELINE,
  reportFromBrief,
  runBackgroundWork,
  startOneOff
} from './plugin-work-routes'
import { addCheckout } from './recovery-checkout'

const openHost = recoveryHosts()
const { projectKey } = LOCAL_WORKTREE

const PATH = 'src/limits.ts'
const CANARY = 'CANARY-NEWER-LIMIT'
const APPROVED = [
  '/** Agreed with the owner. */',
  'export const LIMITS = {',
  '  items: 40,',
  '  depth: 6,',
  "  // Don't raise it before the parser streams.",
  '  bytes: 65_536',
  '}'
].join('\n')
const fileWith = (lines: string) => `import { parse } from './parse'\n\n${lines}\n\nparse(LIMITS)\n`

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** Lines 3 to 9 of a file with uncommitted changes, saved as an exact copy. */
async function saveLines(host: PluginRecoveryHost) {
  const checkout = await addCheckout(host, {
    path: PATH,
    committed: fileWith(APPROVED.replace('40', '20')),
    working: fileWith(APPROVED)
  })
  const copy = await saveExactCopy(host, LOCAL_WORKTREE, {
    kind: 'workspace-path',
    workspaceKey: checkout.workspaceKey,
    path: PATH,
    item: 'file',
    lines: { start: 3, end: 9, digest: sha256(APPROVED) }
  })
  return { checkout, copy, ref: { ...copy.ref, required: true } }
}

function startLoop(host: PluginRecoveryHost, ref: HandoffResourceRef) {
  return host.loops.owner.create({
    ...INPUT,
    worktreeId: GIT_WORKTREE,
    config: {
      ...INPUT.config,
      done: {},
      caps: { maxIterations: 1 },
      handoff: { version: 1, policy: 'clean', resources: [ref] }
    }
  })
}

/** Runs one more iteration, which a clean handoff always gives to a new session. */
async function runReplacement(host: PluginRecoveryHost, loopId: string) {
  await host.loops.owner.resume(loopId, { addIterations: 1 })
  return host.loops.idle(loopId)
}

/** One stage with a reviewer first and a fixer after each rejection. Only the reviewer gets the copy. */
async function saveReview(host: PluginRecoveryHost, ref: HandoffResourceRef): Promise<void> {
  await createPipeline(host, projectKey)
  const stage = {
    id: 'review',
    name: 'Review',
    gate: { kind: 'reviewer' },
    rounds: {
      mode: 'check-then-fix',
      max: 5,
      stopOnNoProgress: false,
      check: { prompt: 'Review it.', handoff: { policy: 'clean', resources: [ref] } },
      fix: { prompt: 'Fix it.' }
    }
  }
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'definition.saveDefinition',
    payload: {
      expectedRevision: 1,
      definition: { id: PIPELINE, name: 'Recovery check', stages: [stage] }
    }
  })
}

const prompts = (host: PluginRecoveryHost) => host.agents.started.map(({ prompt }) => prompt ?? '')
const roles = (host: PluginRecoveryHost) =>
  onlyRun(host, projectKey).stages.review?.sessions.map(({ role }) => role)

/** The reviewer rejects the work, and the background job starts an agent to fix it. */
async function reject(host: PluginRecoveryHost): Promise<void> {
  const verdict = {
    status: 'fail',
    summary: 'Empty input still fails.',
    reviewedCommit: host.headOid
  }
  expect(await reportFromBrief(host, LOCAL_WORKTREE, 'stage_verdict', verdict)).toMatchObject({
    ok: true
  })
  expect(await reportFromBrief(host, LOCAL_WORKTREE, 'stage_advance')).toMatchObject({
    value: { outcome: 'failed' }
  })
  await runBackgroundWork(host)
  expect(roles(host)?.at(-1)).toBe('fix')
}

/** The fixer commits and hands over, and the background job asks for the next review. */
async function handOverFix(host: PluginRecoveryHost, commit: string): Promise<void> {
  host.headOid = commit.repeat(40)
  await reportFromBrief(host, LOCAL_WORKTREE, 'stage_advance')
  await runBackgroundWork(host)
}

const rows = z.array(z.object({ key: z.string(), digest: z.string(), body_json: z.string() }))

function readEvidence(host: PluginRecoveryHost) {
  const store = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    const { runId } = onlyRun(host, projectKey)
    const attempts = new EvidenceLedger(store)
      .records(projectKey, runId)
      .filter((record) => record.record === 'attempt')
    return {
      manifests: attempts.flatMap(({ handoff }) => handoff ?? []),
      rows: rows.parse(
        store.db.prepare('SELECT key, digest, body_json FROM run_evidence ORDER BY seq').all()
      ),
      snapshots: store.db.prepare('SELECT digest, body_json FROM run_snapshots').all()
    }
  } finally {
    store.db.close()
  }
}

const copiesIn = ({ inputs }: Pick<HandoffManifest, 'inputs'>) =>
  inputs.flatMap(({ kind, digest, source }) => (kind === 'resource' ? [{ digest, source }] : []))

const named = ({ provider, id, revision, digest }: HandoffResourceRef) => [
  { digest, source: { provider, id, revision } }
]

it('gives a loop and a reviewer the approved lines after their source is gone, until the copy is deleted', async () => {
  const host = await openHost()
  host.loops.endsTurns = true
  const { checkout, copy, ref } = await saveLines(host)
  expect(ref.revision).toMatch(/^git:[0-9a-f]{40}:[0-9a-f]{64}$/)
  await saveReview(host, ref)
  const { id: loopId } = await startLoop(host, ref)
  expect(await host.loops.idle(loopId)).toMatchObject({ pauseReason: 'cap-iterations' })

  await checkout.overwrite(fileWith(CANARY))
  expect(await copy.unlinkResource()).toMatchObject({ ok: true })
  await checkout.remove()

  await runReplacement(host, loopId)
  expect(await startOneOff(host, LOCAL_WORKTREE, 'start-1')).toMatchObject({ status: 'started' })
  expect(host.loops.launches).toBe(2)
  expect(roles(host)).toEqual(['check'])
  const loopBefore = JSON.stringify(host.loops.handoffs(loopId))
  const runBefore = readEvidence(host)

  host.restart()
  await reject(host)
  await handOverFix(host, 'b')
  await runReplacement(host, loopId)
  expect(host.loops.launches).toBe(3)
  expect(roles(host)).toEqual(['check', 'fix', 'check'])

  const reviews = [prompts(host)[0], prompts(host)[2]]
  expect(host.loops.prompts).toHaveLength(3)
  for (const prompt of [...host.loops.prompts, ...reviews]) {
    expect(prompt).toContain(asSavedData(APPROVED))
  }
  expect(prompts(host)[1]).not.toContain(asSavedData(APPROVED))
  expect([...host.loops.prompts, ...prompts(host)].join('\n')).not.toContain(CANARY)
  const loopManifests = host.loops.handoffs(loopId).map(({ manifest }) => manifest)
  expect(loopManifests.map(copiesIn)).toEqual([named(ref), named(ref), named(ref)])
  expect(readEvidence(host).manifests.map(copiesIn)).toEqual([named(ref), named(ref)])

  await reject(host)
  expect(await copy.remove()).toMatchObject({ ok: true })
  await handOverFix(host, 'c')
  expect(await runReplacement(host, loopId)).toMatchObject({
    state: 'paused',
    pauseReason: 'handoff',
    pauseDetail: 'no new session was given the task: exact copy 1 was deleted'
  })
  expect(host.loops.launches).toBe(3)
  expect(host.loops.prompts).toHaveLength(3)
  expect(roles(host)).toEqual(['check', 'fix', 'check', 'fix'])
  expect(host.agents.started).toHaveLength(4)
  expect(onlyRun(host, projectKey).stages.review?.decisions).toMatchObject([
    { kind: 'handoff-paused', state: 'pending' }
  ])
  expect(onlyWorkstream(host, projectKey).decisions).toMatchObject([
    { question: expect.stringContaining('Exact copy 1 was deleted.') }
  ])

  const runAfter = readEvidence(host)
  expect(runAfter.rows.slice(0, runBefore.rows.length)).toEqual(runBefore.rows)
  expect(runAfter.snapshots).toEqual(runBefore.snapshots)
  expect(JSON.stringify(host.loops.handoffs(loopId).slice(0, 2))).toBe(loopBefore)
})

it('gives the copy to one reviewer, under one manifest, when its launch is asked for twice', async () => {
  const host = await openHost()
  const { ref } = await saveLines(host)
  await saveReview(host, ref)
  const lost = host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
  expect(await startOneOff(host, LOCAL_WORKTREE, 'start-1')).toMatchObject({
    status: 'unconfirmed'
  })
  await lost
  await runBackgroundWork(host)
  const asked = host.requests.filter(({ route }) => route.includes(' scope.startWorker@'))
  expect(asked.length).toBeGreaterThan(1)
  expect(host.agents.launchRequests).toBe(1)
  expect(prompts(host)).toEqual([expect.stringContaining(asSavedData(APPROVED))])
  expect(roles(host)).toEqual(['check'])
  expect(readEvidence(host).manifests.map(copiesIn)).toEqual([named(ref)])
})

it('gives the copy to one session when the host exits while a loop starts it', async () => {
  const host = await openHost()
  host.loops.endsTurns = true
  const { ref } = await saveLines(host)
  const { id: loopId } = await startLoop(host, ref)
  await host.loops.idle(loopId)
  const exited = host.boundaries.arm('agent.launchTerminal performed', 'host')
  await host.loops.owner.resume(loopId, { addIterations: 1 })
  await exited
  host.restart()
  expect(host.loops.owner.get(loopId)).toMatchObject({ pauseReason: 'interrupted-by-restart' })
  expect(host.loops.prompts).toHaveLength(1)

  // Also starts the worker, which a loop only waits a few seconds for.
  expect(await host.invoke('project-resources', 'inputs.list', { projectKey })).toMatchObject({
    value: { items: [{ id: ref.id, usedBy: { loops: 1, runs: 0 } }] }
  })
  await host.loops.owner.resume(loopId)
  await host.loops.idle(loopId)
  expect(host.loops.prompts).toEqual([
    expect.stringContaining(asSavedData(APPROVED)),
    expect.stringContaining(asSavedData(APPROVED))
  ])
  const sent = host.loops.handoffs(loopId).filter(({ state }) => state === 'sent')
  expect(sent.map(({ n, attempt }) => [n, attempt])).toEqual([
    [1, 0],
    [2, 1]
  ])
  expect(sent.map(({ manifest }) => copiesIn(manifest))).toEqual([named(ref), named(ref)])
})
