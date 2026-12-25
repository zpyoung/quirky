import { describe, expect, it } from 'vitest'
import {
  EXECUTION_HOST_METHODS,
  MOBILE_RPC_METHOD_ROUTES
} from './runtime-rpc-mobile-method-routing'
import { PAIRED_DESKTOP_METHODS } from './runtime-rpc-mobile-paired-desktop-methods'

describe('mobile RPC method routing census', () => {
  it('tags every routed method exactly once', () => {
    expect(PAIRED_DESKTOP_METHODS.length + EXECUTION_HOST_METHODS.length).toBe(
      MOBILE_RPC_METHOD_ROUTES.size
    )
  })

  it.each([
    'jira.connect',
    'jira.status',
    'jira.listIssues',
    'jira.searchIssues',
    'jira.getIssue',
    'jira.issueComments'
  ])('keeps %s on the paired desktop that owns its Jira connection', (method) => {
    expect(MOBILE_RPC_METHOD_ROUTES.get(method)).toBe('paired-desktop')
  })

  it('routes no per-section collapse write while the sidebar-inputs switch is off', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.has('ui.setCollapsed')).toBe(false)
  })

  it('sends a targeted status to the server, whose features a server workspace gates on', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.get('status.get')).toBe('execution-host')
  })

  it.each(['ask.subscribe', 'ask.snapshot', 'ask.answer', 'ask.cancel', 'ask.updatePartial'])(
    'lets the phone call %s on the host that owns the asking terminal',
    (method) => {
      expect(MOBILE_RPC_METHOD_ROUTES.get(method)).toBe('execution-host')
    }
  )

  it('lets the phone create and recolor tags on the owning host, but not delete them', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.get('worktreeTag.create')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.get('worktreeTag.update')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.has('worktreeTag.delete')).toBe(false)
  })

  it('keeps ask.register and ask.wait off the phone allowlist', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.has('ask.register')).toBe(false)
    expect(MOBILE_RPC_METHOD_ROUTES.has('ask.wait')).toBe(false)
  })

  it('routes read-only SCM and local branch switching from phones, not desktop SCM mutations', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.get('git.scm')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.get('git.switchLocalBranch')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.get('git.folderScmMutate')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.get('git.graphCommitAction')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.has('git.scmMutate')).toBe(false)
  })

  it('tells a phone how a review behaves, without the source that only a desktop shows', () => {
    expect(MOBILE_RPC_METHOD_ROUTES.get('git.reviewBehavior')).toBe('execution-host')
    expect(MOBILE_RPC_METHOD_ROUTES.has('git.reviewSource')).toBe(false)
  })

  it.each([
    'git.pausedOperation',
    'git.updatePausedOperation',
    'github.markPRReadyForReview',
    'plugins.readProvider'
  ])('routes %s to the workspace execution host', (method) =>
    expect(MOBILE_RPC_METHOD_ROUTES.get(method)).toBe('execution-host')
  )
})
