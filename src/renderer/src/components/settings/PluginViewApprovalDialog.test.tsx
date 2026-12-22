// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { PluginViewApprovalDialog } from './PluginViewApprovalDialog'
import { clickElement, findButton, renderNode, unmountRendered } from './plugin-approval-test-dom'
import { agentRow, viewRow } from './plugin-approval-test-rows'

const decideApproval = vi.fn()
const reload = vi.fn()
const onClose = vi.fn()
const onApproved = vi.fn()

beforeEach(() => {
  decideApproval.mockResolvedValue({ kind: 'decided', row: { ...viewRow, state: 'approved' } })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { plugins: { decideApproval } }
  })
})

afterEach(() => {
  unmountRendered()
  vi.resetAllMocks()
  Reflect.deleteProperty(window, 'api')
})

async function renderDialog(row: PluginApprovalRow = viewRow): Promise<void> {
  await renderNode(
    <PluginViewApprovalDialog
      row={row}
      agents={[agentRow]}
      reload={reload}
      onClose={onClose}
      onApproved={onApproved}
    />
  )
}

const acknowledgement = () => document.body.querySelector('[role="checkbox"]')!

describe('PluginViewApprovalDialog', () => {
  it('keeps Allow off until the full-access box is checked', async () => {
    await renderDialog()

    expect(document.body.textContent).toContain('This code runs as part of the Quirky app.')
    expect(findButton('Allow view').disabled).toBe(true)
    await clickElement(acknowledgement())
    await clickElement(findButton('Allow view'))

    expect(decideApproval).toHaveBeenCalledWith({
      pluginKey: 'acme.pi-bolt',
      subject: { kind: 'view', id: 'chat' },
      reviewedFingerprint: 'sha256-view-1',
      decision: 'approve'
    })
    expect(onApproved).toHaveBeenCalledOnce()
  })

  it('declines with Use built-in view, without the box', async () => {
    await renderDialog()

    await clickElement(findButton('Use built-in view'))

    expect(decideApproval).toHaveBeenCalledWith(expect.objectContaining({ decision: 'decline' }))
  })

  it('names the kit version needed and the one here, and cannot be allowed', async () => {
    await renderDialog({
      ...viewRow,
      fingerprint: null,
      problem: 'contract-unsupported',
      view: { linked: false, defaultFor: ['pi-bolt'], requiresKit: 2 }
    })

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'This view needs chat-view@2. This Quirky has chat-view@1.'
    )
    await clickElement(acknowledgement())
    expect(findButton('Allow view').disabled).toBe(true)
  })

  it('asks for the box again after the view code changed under it', async () => {
    decideApproval.mockRejectedValueOnce(new Error('plugin_approval_stale'))
    reload.mockResolvedValue([{ ...viewRow, fingerprint: 'sha256-view-2' }])
    await renderDialog()

    await clickElement(acknowledgement())
    await clickElement(findButton('Allow view'))

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('wasn’t saved')
    expect(findButton('Allow view').disabled).toBe(true)
  })
})
