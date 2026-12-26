import { expect, it } from 'vitest'
import { improveObjective, raceOf } from './adaptive-loop.test-fixture'
import { RUNTIME_CAPABILITIES } from '../protocol-version'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY,
  LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from './capability'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import type { LoopAgentPlan } from './loop-agent-plan'
import type { LoopRubric } from './loop-rubric'
import { missingLoopSettingCapability } from './loop-config-capabilities'
import { TRADEOFF_CHECKPOINT_POLICY } from './loop-tradeoff-setup'

const size = {
  id: 'size',
  command: 'size',
  timeoutSeconds: 60,
  unit: 'KB',
  direction: 'decrease' as const,
  minimumChange: 1
}
const adaptive = {
  version: 1 as const,
  evidenceScope: 'loop' as const,
  objective: { ...improveObjective, tradeoffs: { metrics: [size] } }
}

it('names what an older host lacks before it gets settings it would refuse', () => {
  const settings = { adaptive, checkpoints: TRADEOFF_CHECKPOINT_POLICY }
  const known: string[] = [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]
  expect(missingLoopSettingCapability(settings, known)).toBe(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY)
  known.push(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY)
  expect(missingLoopSettingCapability(settings, known)).toBe(LOOPS_TRADEOFFS_RUNTIME_CAPABILITY)
  known.push(LOOPS_TRADEOFFS_RUNTIME_CAPABILITY)
  expect(missingLoopSettingCapability(settings, known)).toBeNull()
  expect(missingLoopSettingCapability({ race: raceOf(2) }, known)).toBe(
    LOOPS_RACES_RUNTIME_CAPABILITY
  )
  expect(missingLoopSettingCapability({ resetApproval: 'ask' }, known)).toBe(
    LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY
  )
  // removing the policy sends the key as well
  expect(missingLoopSettingCapability({ checkpoints: null }, [])).toBe(
    LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY
  )
})

it('keeps a screenshot from a host whose judge would refuse it, and nothing else', () => {
  const judgedOn = (artifact: LoopRubric['artifacts'][number]): AdaptiveLoopConfig => ({
    ...adaptive,
    objective: {
      ...improveObjective,
      comparison: {
        rubric: {
          version: 1,
          id: 'page',
          revision: 1,
          criteria: [
            {
              id: 'legend',
              name: 'The chart has a legend',
              role: 'mandatory',
              anchors: [
                { score: 0, observable: 'No legend' },
                { score: 1, observable: 'A legend' }
              ],
              passAt: 1,
              evidence: [artifact.kind]
            }
          ],
          minimumScored: 0
        },
        artifacts: [artifact],
        maxSamples: 1,
        pairwise: true
      }
    }
  })
  const known = [LOOPS_ADAPTIVE_RUNTIME_CAPABILITY, LOOPS_RUBRIC_RUNTIME_CAPABILITY]
  const missing = (artifact: LoopRubric['artifacts'][number], capabilities: readonly string[]) =>
    missingLoopSettingCapability({ adaptive: judgedOn(artifact) }, capabilities)
  const screenshot = { id: 'page', kind: 'screenshot' as const, path: 'page.png' }
  expect(missing({ id: 'page', kind: 'text', path: 'page.md' }, known)).toBeNull()
  expect(missing(screenshot, known)).toBe(LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY)
  expect(missing(screenshot, RUNTIME_CAPABILITIES)).toBeNull()
})

it('keeps an agent plan from a host that would drop it or refuse the hand-over', () => {
  const plan: LoopAgentPlan = {
    version: 1,
    exploration: 'new-approach',
    pool: [],
    maxChanges: 4
  }
  const missing = (agents: LoopAgentPlan | null, known: string[]) =>
    missingLoopSettingCapability({ agents }, known)
  expect(missing(plan, [])).toBe(LOOPS_AGENTS_RUNTIME_CAPABILITY)
  expect(missing(null, [])).toBe(LOOPS_AGENTS_RUNTIME_CAPABILITY)
  const known = [LOOPS_AGENTS_RUNTIME_CAPABILITY]
  expect(missing(plan, known)).toBeNull()
  for (const rotating of [
    { ...plan, exploration: 'other-agents' as const },
    { ...plan, exploration: 'keep-going' as const, rotateEvery: 2 }
  ]) {
    expect(missing(rotating, known)).toBe(LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY)
  }
  const offered = [...RUNTIME_CAPABILITIES]
  expect(missing({ ...plan, exploration: 'other-agents' }, offered)).toBeNull()
  expect(missingLoopSettingCapability({ race: raceOf(2) }, offered)).toBeNull()
})

it('asks for each capability of settings that are used together', () => {
  const settings = {
    adaptive,
    checkpoints: TRADEOFF_CHECKPOINT_POLICY,
    handoff: { version: 1, policy: 'adaptive' },
    referee: { version: 1, mode: 'advise' }
  } as const
  const known: string[] = []
  const missing: string[] = []
  for (
    let next = missingLoopSettingCapability(settings, known);
    next;
    next = missingLoopSettingCapability(settings, known)
  ) {
    known.push(next)
    missing.push(next)
  }
  expect(missing).toEqual([
    LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
    LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
    LOOPS_TRADEOFFS_RUNTIME_CAPABILITY,
    LOOPS_HANDOFF_RUNTIME_CAPABILITY,
    LOOPS_REFEREE_RUNTIME_CAPABILITY
  ])
  expect(missingLoopSettingCapability({}, [])).toBeNull()
})
