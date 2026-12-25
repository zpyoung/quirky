import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate,
  type Stage
} from './helpers/one-off-pipeline-run'

afterEach(closeOneOffPipelineRuns)

const PLAN: Stage = {
  id: 'plan',
  name: 'Plan',
  prompt: 'Plan it.',
  required: true,
  gate: shellGate,
  handoffApproval: true
}
const reviewed: Partial<Stage> = {
  gate: { kind: 'reviewer' },
  handoff: { policy: 'evidence-only' }
}

const roles = (f: OneOffPipelineRun) => f.stage.sessions.map(({ role }) => role)
const lastReason = (f: OneOffPipelineRun) => f.stage.gateResults.at(-1)?.reason

/** Build, after a plan the owner approved for the current commit. */
async function afterPlan(stage: Partial<Stage>): Promise<OneOffPipelineRun> {
  const f = new OneOffPipelineRun()
  await f.start(stage, undefined, [PLAN])
  await f.handOver(0)
  await f.answer('approve')
  return f
}

describe('an approval that came after the work changed', () => {
  it('passes on what the owner wrote, and no approval', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoffApproval: true, handoff: { policy: 'evidence-only' } })
    await f.handOver(0)
    f.commit += 1
    await f.answer('approve', 'Keep the old flag.')
    expect(f.stage.status).not.toBe('passed')
    expect(f.starts).toHaveLength(1)

    await f.answer('send-back', 'Rename the new one.')
    expect(f.starts).toHaveLength(2)
    expect(f.starts[1]?.prompt).toMatch(
      /approved this stage before its work changed[\s\S]*Keep the old flag\.[\s\S]*Rename the new one\./
    )
    expect(f.attempts.at(-1)?.handoff?.authority.approvals).toEqual([])
  })
})

describe('a verdict that names the author of the work', () => {
  it('does not pass the stage', async () => {
    const f = new OneOffPipelineRun()
    await f.start(reviewed)
    await f.review(0, 'pass')
    expect((await f.handOver(0)).outcome).toBe('failed')
    expect(lastReason(f)).toBe('verdict_from_author')
  })

  it('does not pass it while the start of that author is unconfirmed', async () => {
    const f = new OneOffPipelineRun()
    await f.start(reviewed)
    await f.handOver(0)
    await f.tick()
    await f.reject(1, 'Empty input still fails.')
    await f.handOver(1)
    await f.tickWithLostReply()
    expect(f.stage.startingHandoff).toMatchObject({ role: 'work' })
    await f.review(2, 'pass')
    expect((await f.handOver(2)).outcome).toBe('failed')
    expect(lastReason(f)).toBe('verdict_from_author')
  })
})

describe('the last verified result a new agent is told about', () => {
  async function checkpointAfter(gate: Stage['gate']) {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' } }, undefined, [
      { id: 'first', name: 'First', prompt: 'Begin.', required: true, gate }
    ])
    const isReproduction = gate.kind === 'evidence' && gate.check === 'test-fails-now'
    f.output = isReproduction ? 'FAIL parser.test.ts: expected 2 got 3' : ''
    await f.engine.advanceStage(projectKey, {
      runId: f.runId,
      stageId: 'first',
      handoffId: f.handoffId(0),
      ...(isReproduction
        ? {
            declaredTest: {
              memberKey: 'primary',
              testFilePath: 'parser.test.ts',
              command: 'pnpm test'
            },
            lockedTestContents: 'it.fails()'
          }
        : {})
    })
    await f.tick()
    expect(f.run.stages.first?.passedBy).toBe('gate')
    return f.attempts.at(-1)?.handoff?.checkpoint
  }

  it('is the commit an earlier check passed on', async () => {
    expect(await checkpointAfter(shellGate)).toMatchObject({
      id: expect.stringMatching(/^commit:/)
    })
  })

  it('is not a commit that only holds a failing test', async () => {
    expect(
      await checkpointAfter({ kind: 'evidence', check: 'test-fails-now', attempts: 1 })
    ).toBeNull()
  })
})

it('has work reviewed again when its verdict was recorded with uncommitted files', async () => {
  const f = new OneOffPipelineRun()
  await f.start(reviewed)
  await f.handOver(0)
  await f.tick()
  f.uncommitted = ['notes.md']
  await f.review(1, 'pass')
  f.uncommitted = []
  await f.handOver(1)
  expect(lastReason(f)).toBe('reviewed_on_dirty_tree')
  await f.tick()
  expect(roles(f)).toEqual(['work', 'check', 'check'])
})

it('changes nothing for the late verdict of a replaced reviewer', async () => {
  const f = await afterPlan(reviewed)
  await f.handOver(1)
  await f.tick()
  f.loseSession()
  await f.tick()
  f.commit += 1
  const { revision } = f.run
  await expect(f.review(2, 'pass')).rejects.toThrow('session_replaced')
  expect(f.run.revision).toBe(revision)
})

it('says on the card of a stalled stage which earlier proof no longer covers the work', async () => {
  const f = await afterPlan({
    gate: { ...shellGate, attempts: 9 },
    handoff: { policy: 'adaptive' },
    referee: { mode: 'act' }
  })
  f.commit += 1
  const asked = vi.spyOn(f.scope, 'requestDecision')
  f.output = 'FAIL parser.test.ts: expected 2 got 3'
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await f.handOver(f.starts.length - 1)
    await f.tick()
  }
  expect(f.pendingDecision?.kind).toBe('progress-stalled')
  expect(asked.mock.calls.at(-1)?.[1].body).toContain('Plan was accepted at')
})
