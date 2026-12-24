import { describe, expect, it } from 'vitest'
import { formatTerminalList } from './format'
import type { RuntimeTerminalListResult, RuntimeTerminalSummary } from '../shared/runtime-types'

function terminal(overrides: Partial<RuntimeTerminalSummary> = {}): RuntimeTerminalSummary {
  return {
    handle: 'term_1',
    ptyId: 'pty-1',
    worktreeId: 'repo::/repo',
    worktreePath: '/repo',
    branch: 'main',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    title: 'worker',
    connected: true,
    writable: true,
    lastOutputAt: null,
    preview: '',
    ...overrides
  }
}

function listResult(overrides: Partial<RuntimeTerminalListResult> = {}): RuntimeTerminalListResult {
  return { terminals: [terminal()], totalCount: 1, truncated: false, ...overrides }
}

describe('formatTerminalList host identity', () => {
  it('prints the execution host each terminal runs on', () => {
    const output = formatTerminalList(
      listResult({ terminals: [terminal({ executionHostId: 'ssh:box-1' })] })
    )

    expect(output).toContain('host=ssh:box-1')
  })

  it('keeps both the orphan status and the stable session address', () => {
    const id = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
    const output = formatTerminalList(
      listResult({ terminals: [terminal({ orphaned: true, quirkySessionId: id })] })
    )

    expect(output).toContain('connected  orphaned')
    expect(output).toContain(`session: quirky_session_id:${id}`)
  })

  it('prints unverifiable, not local, for a row whose host the runtime could not name', () => {
    const output = formatTerminalList(listResult({ terminals: [terminal()] }))

    expect(output).toContain('host=unverifiable')
    expect(output).not.toContain('host=local')
  })
})

describe('formatTerminalList pane titles', () => {
  it("prints a pane's user name over the terminal title, and the title when the host sends none", () => {
    const named = formatTerminalList(listResult({ terminals: [terminal({ paneTitle: 'server' })] }))
    expect(named).toContain('term_1  server  connected')
    expect(formatTerminalList(listResult())).toContain('term_1  worker  connected')
  })
})

describe('formatTerminalList plugin ownership', () => {
  it('names the Naming ideas participants and owning plugin before cleanup', () => {
    const output = formatTerminalList(
      listResult({
        terminals: ['Claude', 'Claude 2'].map((name) =>
          terminal({
            title: `Naming ideas: ${name}`,
            pluginSession: { pluginKey: 'workday.group-chat', sessionId: name }
          })
        )
      })
    )
    expect(output).toContain('Naming ideas: Claude')
    expect(output).toContain('Naming ideas: Claude 2')
    expect(output).toContain('plugin: workday.group-chat')
    expect(output).toContain('check for an open plugin conversation before closing')
    expect(output).toContain('name kept participants in your summary')
    expect(formatTerminalList(listResult())).not.toContain('plugin:')
  })
})

describe('formatTerminalList scope declaration', () => {
  it('states the covered and omitted hosts', () => {
    const output = formatTerminalList(
      listResult({
        hostScope: { hostIds: ['local'], omittedHostIds: ['ssh:box-1'] }
      })
    )

    expect(output).toContain('scope: local')
    expect(output).toContain('not covered: ssh:box-1')
  })

  it('keeps an empty listing self-describing instead of reading as absolute', () => {
    const output = formatTerminalList(
      listResult({
        terminals: [],
        totalCount: 0,
        hostScope: { hostIds: ['local'], omittedHostIds: ['ssh:box-1'] }
      })
    )

    expect(output).toContain('No terminals listed')
    expect(output).toContain('scope: local')
    expect(output).toContain('not covered: ssh:box-1')
  })

  it('says the scope is unverifiable when the host predates the field', () => {
    const output = formatTerminalList(listResult())

    expect(output).toContain('scope: unverifiable')
    expect(output).not.toContain('scope: local')
  })
})
