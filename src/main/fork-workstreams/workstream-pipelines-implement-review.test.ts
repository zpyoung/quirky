import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FEATURE_STARTER_YAML,
  LEGACY_FEATURE_STARTER_YAML
} from '../../shared/fork-workstreams/pipeline-starters'
import { parsePipelineYaml } from '../../shared/fork-workstreams/pipeline-yaml'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import {
  createHarness,
  MEMBER_API,
  MEMBER_FOLDER,
  ORCH_CALLER,
  USER_CALLER
} from './pipeline-test-harness'

let cleanup: (() => void) | undefined

afterEach(() => {
  cleanup?.()
  cleanup = undefined
})

const folderMember: Member = {
  hostId: 'local',
  workspaceKey: MEMBER_FOLDER,
  ownership: 'owned',
  repoIdentity: null,
  branch: null,
  addedAt: '2026-12-07T09:50:00.000Z',
  addedBy: 'user'
}

function configuredFeature(rawYaml: string, members?: Member[]) {
  const { definition, issues } = parsePipelineYaml('feature', rawYaml)
  if (!definition) {
    throw new Error(JSON.stringify(issues))
  }
  const h = createHarness({
    members,
    pipelines: {
      feature: {
        id: 'feature',
        filePath: '/unused/feature.yaml',
        valid: true,
        rawYaml,
        definition,
        issues,
        updatedAt: '2026-12-07T09:50:00.000Z'
      }
    }
  })
  h.gitDirty.set(h.apiDir, false)
  cleanup = h.cleanup
  return h
}

describe('Feature Implement gate', () => {
  it.each([
    { label: 'fresh Git worktree', yaml: FEATURE_STARTER_YAML, members: undefined },
    { label: 'folder workspace', yaml: FEATURE_STARTER_YAML, members: [folderMember] },
    { label: 'legacy snapshot', yaml: LEGACY_FEATURE_STARTER_YAML, members: undefined }
  ])('waits for owner review without executing commands ($label)', async ({ yaml, members }) => {
    const h = configuredFeature(yaml, members)
    const runGate = vi.fn(async () => {
      throw new Error('The host must not run an Implement check')
    })
    h.setGateHandler(runGate)
    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'feature', startStageId: 'implement' },
      USER_CALLER
    )
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'No checks run; waiting on approved CI.', testCommand: 'not-an-authorized-check' },
      ORCH_CALLER
    )
    const result = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    if (result.outcome !== 'needs-decision') {
      throw new Error(`Expected pending approval; got ${result.outcome}`)
    }
    expect(result.decision).toMatchObject({
      state: 'waiting-on-you',
      stage: { kind: 'stage-approval', memberKeys: [members ? MEMBER_FOLDER : MEMBER_API] },
      question: expect.stringContaining('Quirky did not run or verify tests')
    })
    expect(result.workstream.pipelineRun?.stages.implement).toMatchObject({
      status: 'waiting-on-you',
      passedBy: null,
      gateResults: []
    })
    expect(
      result.workstream.pipelineRun?.definition.stages.find((stage) => stage.id === 'implement')
        ?.gate.kind
    ).toBe(yaml === LEGACY_FEATURE_STARTER_YAML ? 'evidence' : 'approval')

    const approval = { id: 'ws_1', decisionId: result.decision.id, optionId: 'approve' }
    await expect(
      h.decisions.settle(
        { ...approval, precedentId: 'standing-rule' },
        { agentSessionId: 'liaison_1' }
      )
    ).rejects.toMatchObject({ reason: 'decision_on_floor' })
    for (const caller of [ORCH_CALLER, { agentSessionId: 'claude_foreign_1' }]) {
      await expect(h.decisions.answer(approval, caller)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
    }
    await h.decisions.answer({ ...approval, optionId: 'send-back' }, { agentSessionId: null })
    expect(h.getWorkstream().pipelineRun?.stages.implement).toMatchObject({
      status: 'open',
      passedBy: null
    })

    const next = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    if (next.outcome !== 'needs-decision') {
      throw new Error(`Expected pending approval; got ${next.outcome}`)
    }
    await expect(h.decisions.answer(approval, USER_CALLER)).rejects.toMatchObject({
      reason: 'decision_state'
    })
    expect(h.getWorkstream().pipelineRun?.stages.implement?.status).toBe('waiting-on-you')
    await h.decisions.answer(
      { ...approval, decisionId: next.decision.id },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.stages.implement).toMatchObject({
      status: 'passed',
      passedBy: 'approved',
      gateResults: []
    })
    expect(runGate).not.toHaveBeenCalled()
  })

  it('still requires the result of an explicitly configured custom test gate', async () => {
    const h = configuredFeature(
      LEGACY_FEATURE_STARTER_YAML.replace('timeoutSeconds: 600', 'timeoutSeconds: 20')
    )
    h.setGateHandler(async ({ stage }) => [
      {
        memberKey: MEMBER_API,
        hostId: 'local',
        status:
          stage.gate.kind === 'evidence' && stage.gate.timeoutSeconds === 20 ? 'failed' : 'passed',
        summary: 'Configured check failed',
        outputTail: null
      }
    ])
    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'feature', startStageId: 'implement' },
      USER_CALLER
    )
    await expect(h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)).resolves.toMatchObject({
      outcome: 'gate-failed',
      gateResults: [{ status: 'failed' }],
      workstream: { pipelineRun: { stages: { implement: { status: 'open', passedBy: null } } } }
    })
  })
})
