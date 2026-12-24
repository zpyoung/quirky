import { describe, expect, it } from 'vitest'
import { makeTab } from '../../store/slices/store-session-test-harness'
import { buildWorktreeAgentRows } from './worktree-agent-rows'
import { getCompactAgentPrimary } from './worktree-card-compact-agent-row'

const NOW = new Date('2026-12-24T12:00:00.000Z').getTime()
const TAB_ID = 'tab-1'

// The three agent lines on the Workspace board in round 18, as the accessibility tree read them.
const AVATAR_ASKS = `From the user's avatar, on this computer. The user asks: "WRK5-7 in Roundtable: nobody ever s...`
const AVATAR_ISSUE = `From the user's avatar, on this computer. Issue WRK4-23 is filed in project:github:zpyoung/wo...`
const PASTED = `<pasted_content id="6972"> Feature (the user's words): "Let me put my own short label on a ch...`

function row(prompt: string, customTitle?: string) {
  const [agent] = buildWorktreeAgentRows({
    tabs: [makeTab({ id: TAB_ID, worktreeId: 'wt-1', ...(customTitle ? { customTitle } : {}) })],
    entries: [
      {
        paneKey: `${TAB_ID}:11111111-1111-4111-8111-111111111111`,
        state: 'working',
        prompt,
        updatedAt: NOW,
        stateStartedAt: NOW,
        stateHistory: [],
        agentType: 'claude'
      }
    ],
    retained: [],
    ptyIdsByTabId: { [TAB_ID]: ['pty-1'] },
    now: NOW
  })
  if (!agent) {
    throw new Error('expected one agent row')
  }
  return agent
}

describe('the agent line on a Workspace board card', () => {
  it.each([
    [AVATAR_ASKS, 'WRK5-7 in Roundtable: nobody ever s...'],
    [PASTED, `Feature (the user's words): "Let me put my own short label on a ch...`]
  ])('says what the job is, from the prompt or the inferred name: %s', (text, expected) => {
    expect(getCompactAgentPrimary(row(text), null)).toBe(expected)
    expect(getCompactAgentPrimary(row('Add the daily digest'), text)).toBe(expected)
  })

  it('drops the avatar delivery line when it carries no request', () => {
    expect(getCompactAgentPrimary(row(AVATAR_ISSUE), null)).not.toMatch(/avatar/)
    expect(getCompactAgentPrimary(row('Add the daily digest'), AVATAR_ISSUE)).toBe(
      'Add the daily digest'
    )
  })

  it('keeps a name the user gave the tab as they typed it', () => {
    const name = 'You are here: pricing page'
    expect(getCompactAgentPrimary(row(AVATAR_ASKS, name), name)).toBe(name)
  })
})
