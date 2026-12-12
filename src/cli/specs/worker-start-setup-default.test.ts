import { describe, expect, it } from 'vitest'
import { resolveWorkerSetupDecision } from '../../shared/rpc-contract/orchestration-worker-start-params'
import { BUNDLED_SKILL_GUIDES } from '../bundled-skill-guides'
import { ORCHESTRATION_WORKER_COMMAND_SPECS } from './orchestration-worker-specs'

describe('worker-start --setup default', () => {
  const notes = ORCHESTRATION_WORKER_COMMAND_SPECS.find(
    (spec) => spec.path.join(' ') === 'orchestration worker-start'
  )?.notes?.join('\n')

  it('is what the parser applies, in the help and in the bundled guides', () => {
    expect(resolveWorkerSetupDecision(undefined)).toBe('skip')
    expect(resolveWorkerSetupDecision(undefined, 'orchestration_default')).toBe('skip')
    expect(notes).toContain('skip setup by default')
    for (const guide of BUNDLED_SKILL_GUIDES) {
      expect(guide.fullMarkdown).not.toContain('run setup by default')
    }
  })
})
