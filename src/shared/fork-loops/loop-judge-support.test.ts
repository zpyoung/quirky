import { describe, expect, it } from 'vitest'
import { judgeSupportForAgent, rubricAssessorBinary } from './loop-judge-support'

describe('loop judge support', () => {
  it('claims tool-free judging only for the CLI that runs without tools', () => {
    expect(judgeSupportForAgent('claude').judgesWithoutTools).toBe(true)
    // a read-only sandbox still allows reads and shell commands
    expect(judgeSupportForAgent('codex').judgesWithoutTools).toBe(false)
    expect(judgeSupportForAgent('codex').boundsCost).toBe(false)
  })

  it('keeps a Claude loop on its own judge without a selection', () => {
    expect(rubricAssessorBinary('claude', undefined)).toBe('claude')
    expect(rubricAssessorBinary('gemini', undefined)).toBe('claude')
  })

  it('fails closed for a Codex loop until a separate judge is selected', () => {
    expect(rubricAssessorBinary('codex', undefined)).toBeNull()
    expect(rubricAssessorBinary('codex', 'codex')).toBeNull()
    expect(rubricAssessorBinary('codex', 'claude')).toBe('claude')
  })

  it('refuses a selection that cannot run without tools, whatever the loop agent', () => {
    expect(rubricAssessorBinary('claude', 'codex')).toBeNull()
    expect(rubricAssessorBinary('claude', 'claude')).toBe('claude')
  })
})
