import { expect, it } from 'vitest'
import { improveObjective, raceOf } from './adaptive-loop.test-fixture'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from './capability'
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
  // removing the policy sends the key as well
  expect(missingLoopSettingCapability({ checkpoints: null }, [])).toBe(
    LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY
  )
})
