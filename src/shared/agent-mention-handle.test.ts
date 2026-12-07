import { describe, expect, it } from 'vitest'
import {
  AGENT_MENTION_HANDLE_POOL,
  agentMentionHandleProblem,
  normalizeAgentMentionHandle,
  readAgentMentionHandle,
  selectAgentMentionHandle
} from './agent-mention-handle'
import { TUI_AGENT_CONFIG } from './tui-agent-config'

describe('agent mention handles', () => {
  it('names one handle however it is typed', () => {
    expect(normalizeAgentMentionHandle('@Neon')).toBe('neon')
    expect(normalizeAgentMentionHandle('@@neon')).toBe('neon')
    expect(normalizeAgentMentionHandle('  sea-otter ')).toBe('sea-otter')
  })

  it('refuses shapes that cannot follow an @ cleanly', () => {
    for (const input of ['n', '9lives', 'two words', 'trailing-', 'double--dash', 'snake_case']) {
      expect(agentMentionHandleProblem(input)).toBe('format')
    }
  })

  it('reserves every orchestration group and agent name, so @all can never mean a chat', () => {
    for (const input of ['@all', 'idle', 'worktree', '@claude', 'codex', 'mimo', 'cursor', 'pi']) {
      expect(agentMentionHandleProblem(input)).toBe('reserved')
      expect(normalizeAgentMentionHandle(input)).toBeNull()
    }
  })

  it('reserves every harness id, so @@<harness> always means the harness', () => {
    expect(
      Object.keys(TUI_AGENT_CONFIG).filter((id) => agentMentionHandleProblem(id) === null)
    ).toEqual([])
  })

  it('ignores a stored value this build would not write', () => {
    expect(readAgentMentionHandle('neon')).toBe('neon')
    expect(readAgentMentionHandle('Neon')).toBeNull()
    expect(readAgentMentionHandle('all')).toBeNull()
    expect(readAgentMentionHandle(42)).toBeNull()
  })

  it('picks an untaken name, then numbered names once every base name is taken', () => {
    const first = selectAgentMentionHandle(new Set(), () => 0)
    expect(selectAgentMentionHandle(new Set([first]), () => 0)).not.toBe(first)

    const everyBase = new Set(AGENT_MENTION_HANDLE_POOL)
    const overflow = selectAgentMentionHandle(everyBase, () => 0)
    expect(overflow).toMatch(/-2$/)
    expect(normalizeAgentMentionHandle(overflow)).toBe(overflow)
  })
})
