import { describe, expect, it } from 'vitest'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'

describe('buildFakeAgentCommandOverride', () => {
  it('quotes a POSIX command path', () => {
    expect(buildFakeAgentCommandOverride("/tmp/fake agent's/codex")).toBe(
      "'/tmp/fake agent'\"'\"'s/codex'"
    )
  })
})
