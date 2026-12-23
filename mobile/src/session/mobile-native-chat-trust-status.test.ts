import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../src/shared/agent-status-types'
import { parseAskFromStatus } from '../../../src/shared/native-chat-ask'
import { detectAgentPermission, parseApprovalFromStatus } from './mobile-native-chat-permission'
import { parseAgentQuestion } from './mobile-native-chat-question'

const TRUST_SCREENS = [
  {
    name: 'Claude repository',
    agent: 'claude',
    title: 'Trust this repository?',
    context: [
      'Trust this repository?',
      '/work/projects/workday-digest-service',
      'Opened from',
      '/work/workspaces/workday-digest-service/feat-daily-digest',
      'Files here can run code without asking. Learn more',
      'No, exit',
      '❯ Yes, I trust this repository',
      'enter to confirm · esc to cancel'
    ].join('\n')
  },
  {
    name: 'Claude numbered folder',
    agent: 'claude',
    title: 'Trust this folder?',
    context: [
      'Do you trust the files in this folder?',
      '/work/projects/untrusted-folder',
      'Claude Code may read, write, or execute files contained in this directory.',
      '❯ 1. Yes, I trust this folder',
      '2. No, exit',
      'Enter to confirm · Esc to cancel'
    ].join('\n')
  },
  {
    name: 'Codex folder access',
    agent: 'codex',
    title: 'Trust this folder?',
    context: [
      'Folder access',
      '/work/workspaces/workday-shopscout/feat-question-history',
      'Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:',
      '/work/projects/workday-shopscout',
      'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.',
      'Folder settings can run code automatically, even without a model request. Continue only if you',
      'trust these files. Your trust decision will be saved.',
      '› 1. Trust and continue',
      '2. Back to Agent Command Center',
      'enter continue · esc back · ^C quit'
    ].join('\n')
  }
] as const

describe('terminal-only trust status', () => {
  it.each(TRUST_SCREENS)('offers no chat answer card for $name', ({ agent, title, context }) => {
    // trust-dialog-status-observer publishes display metadata, not an answerable ask or agent message
    const row: AgentStatusIpcPayload = {
      state: 'waiting',
      agentType: agent,
      prompt: '',
      interactivePrompt: JSON.stringify({ questions: [{ title }], context }),
      paneKey: 'trust-tab:11111111-1111-4111-8111-111111111111',
      connectionId: null,
      receivedAt: 1,
      stateStartedAt: 1
    }

    expect(parseAskFromStatus(row.interactivePrompt, row.toolName)).toBeNull()
    expect(parseApprovalFromStatus(row.interactivePrompt, row.agentType)).toBeNull()
    expect(detectAgentPermission(row)).toBeNull()
    expect(parseAgentQuestion(row.lastAssistantMessage ?? '')).toBeNull()
  })
})
