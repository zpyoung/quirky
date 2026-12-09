import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager'
import {
  buildAgentSessionContinuationPrompt,
  hasFullAgentSessionContext
} from '@/lib/agent-session-continuation'
import {
  canContinueAgentSessionInNewSession,
  prepareAgentSessionContinuationFromPane
} from './terminal-agent-session-continuation'

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const store = {
  agentStatusByPaneKey: {} as Record<
    string,
    {
      agentType?: string
      prompt?: string
      lastAssistantMessage?: string
      providerSession?: { transcriptPath?: string }
    }
  >,
  tabsByWorktree: {} as Record<string, { id: string; launchAgent?: string | null }[]>
}

vi.mock('@/store', () => ({ useAppStore: { getState: () => store } }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

async function makePane(data: string): Promise<ManagedPane> {
  const terminal = Object.assign(new Terminal({ cols: 80, rows: 4 }), { focus: vi.fn() })
  onTestFinished(() => terminal.dispose())
  const { promise, resolve } = Promise.withResolvers<void>()
  terminal.write(data, resolve)
  await promise
  // SAFETY: Continuation only uses the leaf ID, terminal buffer and focus.
  return { leafId: LEAF_ID, terminal } as unknown as ManagedPane
}

describe('buildAgentSessionContinuationPrompt', () => {
  it('supports focused and full modes from a saved transcript', () => {
    const source = {
      capturedText: 'unused fallback',
      sourceAgent: 'claude' as const,
      transcriptPath: '/home/u/.claude/projects/repo/session.jsonl',
      lastPrompt: 'finish the auth refactor'
    }

    const focused = buildAgentSessionContinuationPrompt(source, 'focused')
    const full = buildAgentSessionContinuationPrompt(source, 'full')

    expect(focused).toContain('Continue work from the prior Quirky session')
    expect(focused).toContain('The prior provider session is read-only context')
    expect(focused).not.toContain('Start a fresh, independent agent session')
    expect(focused).toContain('If the prior task appears complete, say so and wait')
    expect(focused).toContain('Read only the transcript sections needed')
    expect(full).toContain('Read the complete original session transcript')
    expect(full).toContain('/home/u/.claude/projects/repo/session.jsonl')
    expect(full).not.toContain('unused fallback')
  })

  it('falls back to bounded terminal context only in focused mode', () => {
    const source = {
      capturedText: 'User: update settings\nAssistant: editing the form',
      sourceAgent: null
    }

    expect(buildAgentSessionContinuationPrompt(source, 'focused')).toContain(
      'bounded recent terminal capture'
    )
    expect(buildAgentSessionContinuationPrompt(source, 'full')).toBeNull()
  })
  it.each(['opencode', 'opencode2'] as const)(
    'uses captured context for %s SQLite references',
    (sourceAgent) => {
      const source = {
        sourceAgent,
        transcriptPath: '/home/u/.local/share/opencode/opencode.db#ses_proof',
        capturedText: 'user: fix the parser\nassistant: tests remain'
      }
      expect(hasFullAgentSessionContext(source)).toBe(false)
      expect(buildAgentSessionContinuationPrompt(source, 'focused')).toContain('tests remain')
      expect(buildAgentSessionContinuationPrompt(source, 'focused')).not.toContain('opencode.db#')
      expect(buildAgentSessionContinuationPrompt(source, 'full')).toBeNull()
    }
  )

  it('preserves real transcript paths containing a hash', () => {
    const source = {
      sourceAgent: 'opencode' as const,
      transcriptPath: '/home/u/project#one/session.jsonl',
      capturedText: 'fallback'
    }
    expect(hasFullAgentSessionContext(source)).toBe(true)
    expect(buildAgentSessionContinuationPrompt(source, 'full')).toContain(source.transcriptPath)
  })
})

describe('prepareAgentSessionContinuationFromPane', () => {
  it('does not enable session continuation for recognition-only DeepSeek Build', () => {
    expect(canContinueAgentSessionInNewSession('dsb')).toBe(false)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    store.agentStatusByPaneKey = {
      [`tab-1:${LEAF_ID}`]: {
        agentType: 'claude',
        prompt: 'finish the auth refactor',
        lastAssistantMessage: 'The tests still need updating.',
        providerSession: { transcriptPath: '/home/u/.claude/session.jsonl' }
      }
    }
    store.tabsByWorktree = { 'wt-1': [{ id: 'tab-1', launchAgent: 'claude' }] }
  })

  it('prepares a generic request without reading scrollback when a transcript exists', async () => {
    const pane = await makePane('unused scrollback')
    const readBuffer = vi.spyOn(pane.terminal, 'buffer', 'get')
    const request = prepareAgentSessionContinuationFromPane({
      pane,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      groupId: 'group-1',
      workspacePath: '/repo/worktree',
      initialCwd: '/repo/worktree/packages/app'
    })

    expect(readBuffer).not.toHaveBeenCalled()
    expect(request).toMatchObject({
      worktreeId: 'wt-1',
      groupId: 'group-1',
      workspacePath: '/repo/worktree',
      initialCwd: '/repo/worktree/packages/app',
      source: {
        capturedText: '',
        sourceAgent: 'claude',
        transcriptPath: '/home/u/.claude/session.jsonl'
      }
    })
  })

  it.each(['opencode', 'opencode2'] as const)(
    'captures scrollback for a %s SQLite session',
    async (sourceAgent) => {
      store.agentStatusByPaneKey[`tab-1:${LEAF_ID}`] = {
        agentType: sourceAgent,
        providerSession: { transcriptPath: '/tmp/opencode.db#ses_proof' }
      }
      const pane = await makePane('latest\x1b[2Cterminal context')
      const request = prepareAgentSessionContinuationFromPane({
        pane,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        groupId: null,
        workspacePath: '/repo',
        initialCwd: '/repo'
      })
      expect(request?.source.capturedText).toBe('latest  terminal context')
      expect(buildAgentSessionContinuationPrompt(request!.source, 'focused')).toContain(
        'latest  terminal context'
      )
    }
  )

  it('falls back to terminal capture when the provider transcript path is blank', async () => {
    store.agentStatusByPaneKey[`tab-1:${LEAF_ID}`]!.providerSession = { transcriptPath: '   ' }
    const pane = await makePane('latest terminal context')

    const request = prepareAgentSessionContinuationFromPane({
      pane,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      groupId: null,
      workspacePath: '/repo/worktree',
      initialCwd: '/repo/worktree'
    })

    expect(request?.source).toMatchObject({
      capturedText: 'latest terminal context',
      transcriptPath: null
    })
  })
})
