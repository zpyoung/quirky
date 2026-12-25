// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { PluginExtensionApprovalDialog } from './PluginExtensionApprovalDialog'
import { clickElement, findButton, renderNode, unmountRendered } from './plugin-approval-test-dom'
import { extensionRow } from './plugin-approval-test-rows'

const decideApproval = vi.fn()
const reload = vi.fn()

beforeEach(() => {
  decideApproval.mockResolvedValue({ kind: 'decided', row: { ...extensionRow, state: 'approved' } })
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

async function renderDialog(row: PluginApprovalRow = extensionRow): Promise<void> {
  await renderNode(
    <PluginExtensionApprovalDialog
      row={row}
      reload={reload}
      onClose={vi.fn()}
      onApproved={vi.fn()}
    />
  )
}

function checkbox(label: string): HTMLElement {
  const found = Array.from(document.body.querySelectorAll('label'))
    .find((entry) => entry.textContent?.startsWith(label))
    ?.querySelector<HTMLElement>('[role="checkbox"]')
  if (!found) {
    throw new Error(`Missing checkbox ${label}`)
  }
  return found
}

const approved: PluginApprovalRow = {
  ...extensionRow,
  state: 'approved',
  extension: {
    modules: [
      { id: 'run-summary', name: 'Run summary', access: 'read', on: true },
      { id: 'edit-guard', name: 'Edit guard', access: 'write', on: false }
    ],
    allowUntested: false,
    testedVersions: ['1.7.2']
  }
}

describe('PluginExtensionApprovalDialog', () => {
  it('starts with everything off and allows only what was picked', async () => {
    await renderDialog()

    expect(document.body.querySelectorAll('[data-state="checked"]')).toHaveLength(0)
    expect(findButton('Allow modules').disabled).toBe(true)
    await clickElement(checkbox('Run summary'))
    await clickElement(findButton('Allow modules'))

    expect(decideApproval).toHaveBeenCalledWith({
      pluginKey: 'acme.pi-bolt',
      subject: { kind: 'extension', id: 'pi-bolt' },
      reviewedFingerprint: 'sha256-extension-1',
      decision: 'approve',
      modules: ['run-summary'],
      allowUntested: false
    })
  })

  it('says when no version was tested here, and allows one only when asked to', async () => {
    await renderDialog()
    expect(document.body.textContent).toContain(
      'Quirky hasn’t tested its modules on this kind of computer'
    )
    await clickElement(checkbox('Run summary'))
    await clickElement(checkbox('Allow untested versions'))
    await clickElement(findButton('Allow modules'))

    expect(decideApproval).toHaveBeenCalledWith(expect.objectContaining({ allowUntested: true }))
  })

  it('saves a changed choice, and turns every module off', async () => {
    await renderDialog(approved)
    expect(document.body.textContent).toContain('with Pi-Bolt 1.7.2')
    expect(findButton('Close').disabled).toBe(false)
    await clickElement(checkbox('Edit guard'))
    await clickElement(findButton('Save'))
    expect(decideApproval).toHaveBeenLastCalledWith(
      expect.objectContaining({ decision: 'approve', modules: ['run-summary', 'edit-guard'] })
    )
    unmountRendered()

    await renderDialog(approved)
    await clickElement(findButton('Turn all off'))
    expect(decideApproval).toHaveBeenLastCalledWith({
      pluginKey: 'acme.pi-bolt',
      subject: { kind: 'extension', id: 'pi-bolt' },
      reviewedFingerprint: 'sha256-extension-1',
      decision: 'decline'
    })
  })

  it('cannot allow a file it could not read', async () => {
    await renderDialog({ ...extensionRow, fingerprint: null, problem: 'files-missing' })
    await clickElement(checkbox('Run summary'))

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('works without it')
    expect(findButton('Allow modules').disabled).toBe(true)
  })
})
