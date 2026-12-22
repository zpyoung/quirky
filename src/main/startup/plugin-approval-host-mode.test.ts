import { expect, it, vi } from 'vitest'
import { declarePluginApprovalHostMode } from './plugin-approval-host-mode'

it('lets only an app started as quirky serve decide plugin approvals itself', () => {
  const runtime = { declarePluginApprovalsHeadless: vi.fn() }
  declarePluginApprovalHostMode(runtime, { isServeMode: false })
  expect(runtime.declarePluginApprovalsHeadless).not.toHaveBeenCalled()

  declarePluginApprovalHostMode(runtime, { isServeMode: true })
  expect(runtime.declarePluginApprovalsHeadless).toHaveBeenCalledOnce()
})
