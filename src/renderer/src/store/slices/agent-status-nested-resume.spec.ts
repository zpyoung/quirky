import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from './store-test-helpers'
import { sleepingRecordFromEntry } from './agent-status-sleeping-records'
import { getAgentResumeArgv } from '../../../../shared/agent-session-resume'

export function registerAgentStatusNestedResumeTests(): void {
  const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

  afterEach(() => vi.useRealTimers())

  describe('nested provider resume ownership', () => {
    it.each([
      ['ssh-a', 'ssh-b', 'wt-1', 'wt-1', 'codex'],
      [undefined, null, 'wt-1', 'wt-1', 'claude'],
      [undefined, 'ssh-b', 'wt-1', 'wt-1', 'codex'],
      ['ssh-a', 'ssh-a', 'wt-1', 'wt-2', 'codex'],
      ['ssh-a', 'ssh-a', 'wt-1', 'wt-1', 'claude'],
      [
        null,
        'wsl:Ubuntu',
        'repo:://wsl.localhost/Ubuntu/home/user/project',
        'repo:://wsl.localhost/Ubuntu/home/user/project',
        'claude'
      ],
      [
        'wsl:Ubuntu',
        null,
        'repo:://wsl.localhost/Ubuntu/home/user/project',
        'repo:://wsl.localhost/Ubuntu/home/user/project',
        'claude'
      ]
    ] as const)(
      'scopes resume ownership across %s to %s in %s to %s',
      (before, after, oldWorkspace, newWorkspace, agent) => {
        vi.useFakeTimers()
        const store = createTestStore()
        store
          .getState()
          .setAgentStatus(
            PANE,
            { state: 'working', prompt: 'Parent', agentType: 'claude' },
            undefined,
            undefined,
            { connectionId: before, worktreeId: oldWorkspace },
            { providerSession: { key: 'session_id', id: 'claude-parent' } }
          )
        store
          .getState()
          .setAgentStatus(
            PANE,
            { state: 'working', prompt: 'Other', agentType: 'codex' },
            undefined,
            undefined,
            { connectionId: after, worktreeId: newWorkspace },
            { providerSession: { key: 'session_id', id: 'other-codex' } }
          )
        expect(store.getState().agentStatusByPaneKey[PANE]).toMatchObject({
          agentType: agent,
          providerSession: { id: agent === 'claude' ? 'claude-parent' : 'other-codex' }
        })
      }
    )

    it('does not let a nested same-agent CLI replace the live parent session', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Parent work', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-parent' } }
        )
      // A plugin Stop hook's `claude -p` child inherits the pane env; only the host's pane
      // owner still names the parent, so the child's session must not be adopted.
      store.getState().setAgentStatus(
        PANE,
        { state: 'working', prompt: 'Nested hook', agentType: 'claude' },
        'Claude',
        undefined,
        { worktreeId: 'wt-1', tabId: 'tab-1' },
        {
          providerSession: { key: 'session_id', id: 'claude-child' },
          paneOwner: { agent: 'claude', session: 'claude-parent' }
        }
      )
      expect(store.getState().agentStatusByPaneKey[PANE]?.providerSession).toEqual({
        key: 'session_id',
        id: 'claude-parent'
      })
      store.getState().setAgentStatus(
        PANE,
        { state: 'done', prompt: 'Parent work', agentType: 'claude' },
        'Claude',
        undefined,
        { worktreeId: 'wt-1', tabId: 'tab-1' },
        {
          providerSession: { key: 'session_id', id: 'claude-child' },
          paneOwner: { agent: 'claude', session: 'claude-parent' }
        }
      )
      const record = sleepingRecordFromEntry({
        state: store.getState(),
        entry: store.getState().agentStatusByPaneKey[PANE],
        worktreeId: 'wt-1',
        capturedAt: Date.now()
      })
      expect(record?.providerSession).toEqual({ key: 'session_id', id: 'claude-parent' })
      expect(record && getAgentResumeArgv(record.agent, record.providerSession)).toEqual([
        'claude',
        '--resume',
        'claude-parent'
      ])
    })

    it('adopts a same-agent session the host pane owner names as the replacement', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Parent work', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-parent' } }
        )
      store.getState().setAgentStatus(
        PANE,
        { state: 'working', prompt: 'Replacement', agentType: 'claude' },
        'Claude',
        undefined,
        { worktreeId: 'wt-1', tabId: 'tab-1' },
        {
          providerSession: { key: 'session_id', id: 'claude-replacement' },
          paneOwner: { agent: 'claude', session: 'claude-replacement' }
        }
      )
      expect(store.getState().agentStatusByPaneKey[PANE]?.providerSession).toEqual({
        key: 'session_id',
        id: 'claude-replacement'
      })
    })

    it('does not let a nested same-agent heartbeat replace the live parent session', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Parent work', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-parent' } }
        )
      store
        .getState()
        .recordAgentProviderSession(
          PANE,
          'claude',
          { key: 'session_id', id: 'claude-child' },
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' }
        )
      expect(store.getState().agentStatusByPaneKey[PANE]?.providerSession).toEqual({
        key: 'session_id',
        id: 'claude-parent'
      })
      expect(store.getState().sleepingAgentSessionsByPaneKey[PANE]?.providerSession?.id).not.toBe(
        'claude-child'
      )
    })

    it('adopts a fresh same-agent instance session with no proven owner against it', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Parent work', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-parent' } }
        )
      // No pane owner names the parent and no launch token ties this frame to the parent's
      // launch: a fresh provider instance in the same pane, so its session replaces the prior.
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Fresh instance', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-fresh' } }
        )
      expect(store.getState().agentStatusByPaneKey[PANE]?.providerSession).toEqual({
        key: 'session_id',
        id: 'claude-fresh'
      })
    })

    it('does not let a same-launch nested CLI replace the parent session', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store.getState().registerAgentLaunchConfig(
        PANE,
        { agentArgs: '--model sonnet', agentEnv: {} },
        {
          agentType: 'claude',
          launchToken: 'launch-1',
          tabId: 'tab-1',
          leafId: '11111111-1111-4111-8111-111111111111'
        }
      )
      store.getState().setAgentStatus(
        PANE,
        { state: 'working', prompt: 'Parent work', agentType: 'claude' },
        'Claude',
        undefined,
        { worktreeId: 'wt-1', tabId: 'tab-1' },
        {
          providerSession: { key: 'session_id', id: 'claude-parent' },
          launchToken: 'launch-1'
        }
      )
      // The nested child inherits the parent launch token, and the registry recorded that
      // token for the parent session: proven same-launch identity holds the parent session.
      store.getState().setAgentStatus(
        PANE,
        { state: 'working', prompt: 'Nested hook', agentType: 'claude' },
        'Claude',
        undefined,
        { worktreeId: 'wt-1', tabId: 'tab-1' },
        {
          providerSession: { key: 'session_id', id: 'claude-child' },
          launchToken: 'launch-1'
        }
      )
      expect(store.getState().agentStatusByPaneKey[PANE]?.providerSession).toEqual({
        key: 'session_id',
        id: 'claude-parent'
      })
    })

    it('adopts a fresh-instance provider heartbeat carrying a fresh launch token', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Parent work', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-parent' } }
        )
      store
        .getState()
        .recordAgentProviderSession(
          PANE,
          'claude',
          { key: 'session_id', id: 'claude-fresh' },
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { launchToken: 'fresh-launch-1' }
        )
      expect(store.getState().sleepingAgentSessionsByPaneKey[PANE]?.providerSession).toEqual({
        key: 'session_id',
        id: 'claude-fresh'
      })
    })

    it('captures Claude resume after nested Codex status and session metadata arrive', () => {
      vi.useFakeTimers()
      const store = createTestStore()
      store
        .getState()
        .setAgentStatus(
          PANE,
          { state: 'working', prompt: 'Parent work', agentType: 'claude' },
          'Claude',
          undefined,
          { worktreeId: 'wt-1', tabId: 'tab-1' },
          { providerSession: { key: 'session_id', id: 'claude-parent' } }
        )
      for (const state of ['working', 'waiting', 'done'] as const) {
        store
          .getState()
          .setAgentStatus(
            PANE,
            { state, prompt: 'Nested review', agentType: 'codex' },
            'Codex',
            undefined,
            { worktreeId: 'wt-1', tabId: 'tab-1' },
            { providerSession: { key: 'session_id', id: 'nested-codex' } }
          )
        const record = sleepingRecordFromEntry({
          state: store.getState(),
          entry: store.getState().agentStatusByPaneKey[PANE],
          worktreeId: 'wt-1',
          capturedAt: Date.now()
        })
        expect(record).toMatchObject({
          agent: 'claude',
          providerSession: { id: 'claude-parent' }
        })
        if (!record) {
          throw new Error('Expected Claude resume record')
        }
        expect(getAgentResumeArgv(record.agent, record.providerSession)).toEqual([
          'claude',
          '--resume',
          'claude-parent'
        ])
        expect(store.getState().sleepingAgentSessionsByPaneKey[PANE]?.agent).not.toBe('codex')
      }
    })
  })
}
