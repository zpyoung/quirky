import { describe, expect, it } from 'vitest'
import { detectAgentStatusFromTitle } from './agent-title-status'
import { cursorTitleStatus } from './cursor-terminal-title'

describe('cursor-agent status titles', () => {
  it.each([
    ['fix tests - \u{23F3} Working', 'working'],
    ['fix tests - \u{23F3} Working ...', 'working'],
    ['fix tests - \u{2328}\u{FE0F} Running shell command (wt)', 'working'],
    ['fix tests - \u{1F9ED} Planning', 'working'],
    ['fix tests - \u{2753} Waiting for you', 'permission'],
    ['fix tests - \u{1F510} Waiting for confirmation', 'permission'],
    ['fix tests - \u{2705} Ready', 'idle']
  ])('reads %j as %s', (title, status) => {
    expect(cursorTitleStatus(title)).toBe(status)
    expect(detectAgentStatusFromTitle(title)).toBe(status)
  })

  it('leaves review, loading and plain titles unclassified', () => {
    expect(cursorTitleStatus('fix tests - \u{1F50D} Reviewing')).toBeNull()
    expect(cursorTitleStatus('fix tests')).toBeNull()
  })
})
