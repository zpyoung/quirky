import { describe, expect, it } from 'vitest'
import {
  LOOP_JUDGE_SUPPORT,
  RUBRIC_JUDGE_BINARY,
  judgeSupportForAgent,
  rubricJudgeSupport
} from './loop-judge-support'

describe('loop judge support', () => {
  it('claims tool-free judging only for the CLI that runs without tools', () => {
    expect(judgeSupportForAgent('claude').judgesWithoutTools).toBe(true)
    // a read-only sandbox still allows reads and shell commands
    expect(judgeSupportForAgent('codex').judgesWithoutTools).toBe(false)
    expect(judgeSupportForAgent('codex').boundsCost).toBe(false)
  })

  it('judges rubrics with the verified tool-free judge', () => {
    expect(rubricJudgeSupport().judgesWithoutTools).toBe(true)
    expect(rubricJudgeSupport().boundsCost).toBe(true)
    expect(LOOP_JUDGE_SUPPORT[RUBRIC_JUDGE_BINARY]).toBe(rubricJudgeSupport())
  })
})
