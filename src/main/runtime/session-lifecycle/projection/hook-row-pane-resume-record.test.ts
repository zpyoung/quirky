import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status-ipc-payload'
import { hookRowPaneResumeRecord } from './hook-row-pane-resume-record'

const SESSION_ID = '0bc9e9f8-192c-4bd4-beb8-8b745c59c8b0'
const TAB = { id: 'host-tab', title: 'Terminal' }

function row(fields: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'host-tab:11111111-1111-4111-8111-111111111111',
    agentType: 'codex',
    providerSession: { key: 'session_id', id: SESSION_ID },
    prompt: 'hello',
    state: 'done',
    receivedAt: 1,
    stateStartedAt: 1,
    connectionId: null,
    ...fields
  }
}

describe('hookRowPaneResumeRecord', () => {
  it('builds a resume record from the pane’s own local hook row', () => {
    const record = hookRowPaneResumeRecord({ rows: [row()], worktreeId: 'wt-1', tab: TAB })
    expect(record).toMatchObject({
      agent: 'codex',
      worktreeId: 'wt-1',
      providerSession: { key: 'session_id', id: SESSION_ID }
    })
  })

  it('ignores relayed SSH rows and rows from another workspace', () => {
    const rows = [row({ connectionId: 'ssh-1' }), row({ worktreeId: 'other' })]
    expect(hookRowPaneResumeRecord({ rows, worktreeId: 'wt-1', tab: TAB })).toBeNull()
  })

  it('resumes from the newest local row', () => {
    const newest = { key: 'session_id', id: 'newer-session' } as const
    const rows = [row({ receivedAt: 1 }), row({ receivedAt: 2, providerSession: newest })]
    const record = hookRowPaneResumeRecord({ rows, worktreeId: 'wt-1', tab: TAB })
    expect(record?.providerSession).toEqual(newest)
  })

  it('gives nothing without the pane’s tab', () => {
    expect(
      hookRowPaneResumeRecord({ rows: [row()], worktreeId: 'wt-1', tab: undefined })
    ).toBeNull()
  })
})
