import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it, vi } from 'vitest'
import { claudePlanApprovalMode, leaveClaudePlanModeOnApproval } from './claude-plan-approval-mode'

const ALLOW: PermissionResult = { behavior: 'allow', updatedInput: {}, toolUseID: 'tool-plan' }
const DENY: PermissionResult = {
  behavior: 'deny',
  message: 'keep planning',
  toolUseID: 'tool-plan'
}

describe('leaving Claude plan mode on an approved plan', () => {
  it('returns Claude to the mode its first init reported once the plan is approved', () => {
    const setPermissionMode = vi.fn(async () => undefined)
    leaveClaudePlanModeOnApproval(
      { connection: { setPermissionMode }, launchPermissionMode: 'acceptEdits' },
      { toolName: 'ExitPlanMode' },
      ALLOW
    )
    expect(setPermissionMode).toHaveBeenCalledWith('acceptEdits')
  })

  it('leaves the mode alone for a denied plan or any other tool', () => {
    const setPermissionMode = vi.fn(async () => undefined)
    const session = { connection: { setPermissionMode }, launchPermissionMode: 'default' as const }
    leaveClaudePlanModeOnApproval(session, { toolName: 'ExitPlanMode' }, DENY)
    leaveClaudePlanModeOnApproval(session, { toolName: 'Edit' }, ALLOW)
    expect(setPermissionMode).not.toHaveBeenCalled()
  })

  it('never fails the approval when the mode request throws or rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rejecting = vi.fn(async () => {
      throw new Error('control channel closed')
    })
    const throwing = vi.fn(() => {
      throw new Error('connection gone')
    })
    expect(() =>
      leaveClaudePlanModeOnApproval(
        { connection: { setPermissionMode: rejecting } },
        { toolName: 'ExitPlanMode' },
        ALLOW
      )
    ).not.toThrow()
    expect(() =>
      leaveClaudePlanModeOnApproval(
        { connection: { setPermissionMode: throwing } },
        { toolName: 'ExitPlanMode' },
        ALLOW
      )
    ).not.toThrow()
    await Promise.resolve()
    expect(rejecting).toHaveBeenCalledWith('default')
    warn.mockRestore()
  })

  it('reads only modes Claude can leave plan for, else asks for each edit', () => {
    expect(claudePlanApprovalMode({ permissionMode: 'bypassPermissions' })).toBe(
      'bypassPermissions'
    )
    expect(claudePlanApprovalMode({ permissionMode: 'plan' })).toBe('default')
    expect(claudePlanApprovalMode(undefined)).toBe('default')
  })
})
