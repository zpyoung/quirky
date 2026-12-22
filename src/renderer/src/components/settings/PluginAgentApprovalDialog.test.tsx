// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { PluginAgentApprovalDialog } from './PluginAgentApprovalDialog'
import { clickElement, findButton, renderNode, unmountRendered } from './plugin-approval-test-dom'
import { agentRow } from './plugin-approval-test-rows'

const decideApproval = vi.fn()
const runningAgentChats = vi.fn()
const reload = vi.fn()
const onClose = vi.fn()
const onApproved = vi.fn()

beforeEach(() => {
  decideApproval.mockResolvedValue({ kind: 'decided', row: { ...agentRow, state: 'approved' } })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { plugins: { decideApproval, runningAgentChats } }
  })
})

afterEach(() => {
  unmountRendered()
  vi.resetAllMocks()
  Reflect.deleteProperty(window, 'api')
})

async function renderDialog(row: PluginApprovalRow = agentRow): Promise<void> {
  await renderNode(
    <PluginAgentApprovalDialog
      row={row}
      reload={reload}
      onClose={onClose}
      onApproved={onApproved}
    />
  )
}

const text = () => document.body.textContent

describe('PluginAgentApprovalDialog', () => {
  it('shows the exact command, where it is and the access it has', async () => {
    await renderDialog()

    expect(text()).toContain('Allow Pi-Bolt to run an agent?')
    expect(text()).toContain('pi-bolt --mode rpc')
    expect(text()).toContain('/opt/homebrew/bin/pi-bolt')
    expect(text()).toContain('Full access to this Mac.')
    expect(text()).toContain('/Users/me/.pi/agent')
  })

  it('lets only a path or command break anywhere, not the words around it', async () => {
    await renderDialog()

    const breakable = Array.from(document.body.querySelectorAll('.break-all'), (element) =>
      element.textContent?.trim()
    )
    expect(breakable).toEqual([
      'pi-bolt --mode rpc',
      '/opt/homebrew/bin/pi-bolt',
      '/Users/me/.pi/agent'
    ])
    expect(text()).toContain('Found at /opt/homebrew/bin/pi-bolt. Quirky asks again')
  })

  it('quotes and escapes arguments that would not read as what runs', async () => {
    await renderDialog({
      ...agentRow,
      agent: { ...agentRow.agent!, commandLine: ['pi-bolt', 'a b', 'x\u202Ey'] }
    })

    expect(text()).toContain('pi-bolt "a b" "x\\u202ey"')
  })

  it('shows the new and old command when it changed', async () => {
    await renderDialog({
      ...agentRow,
      state: 'changed',
      agent: {
        ...agentRow.agent!,
        commandLine: ['pi-bolt', '--mode', 'rpc', '--extra'],
        previousCommandLine: ['pi-bolt', '--mode', 'rpc']
      }
    })

    expect(text()).toContain('Pi-Bolt wants to run a different command')
    expect(text()).toContain('pi-bolt --mode rpc --extra')
    expect(text()).toContain('Before: pi-bolt --mode rpc')
    expect(findButton('Allow new command').disabled).toBe(false)
  })

  it('shows a version check that is more than a plain flag, escaped like the command', async () => {
    await renderDialog({
      ...agentRow,
      agent: { ...agentRow.agent!, versionCommandLine: ['pi-bolt', '-e', 'a\u202Eb'] }
    })

    expect(text()).toContain('To check its version, it will run')
    expect(text()).toContain('pi-bolt -e "a\\u202eb"')
    expect(text()).not.toContain('Before:')
  })

  it('shows the new and old version check when only it changed', async () => {
    await renderDialog({
      ...agentRow,
      state: 'changed',
      agent: {
        ...agentRow.agent!,
        versionCommandLine: ['pi-bolt', '-e', 'run()'],
        previousVersionCommandLine: ['pi-bolt', '--version']
      }
    })

    expect(text()).toContain('Pi-Bolt wants to run a different command')
    expect(text()).toContain('New version check command')
    expect(text()).toContain('pi-bolt -e run()')
    expect(text()).toContain('Before: pi-bolt --version')
    expect(text()).not.toContain('Before: pi-bolt --mode rpc')
    expect(text()).not.toContain('This changed since you last decided')
    expect(findButton('Allow new command').disabled).toBe(false)
  })

  it('allows exactly what was reviewed', async () => {
    await renderDialog()

    await clickElement(findButton('Allow agent'))

    expect(decideApproval).toHaveBeenCalledWith({
      pluginKey: 'acme.pi-bolt',
      subject: { kind: 'agent', id: 'pi-bolt' },
      reviewedFingerprint: 'sha256-agent-1',
      decision: 'approve'
    })
    expect(onApproved).toHaveBeenCalledOnce()
  })

  it('names the running chats before withdrawing an approval, and then stops them', async () => {
    runningAgentChats.mockResolvedValue([
      { sessionId: 's1', agentName: 'Pi-Bolt', title: 'Fix the parser' }
    ])
    await renderDialog({ ...agentRow, state: 'approved' })

    await clickElement(findButton('Stop allowing'))
    expect(text()).toContain('Fix the parser')
    expect(decideApproval).not.toHaveBeenCalled()

    await clickElement(findButton('Stop and disallow'))

    expect(runningAgentChats).toHaveBeenCalledWith({
      pluginKey: 'acme.pi-bolt',
      agentId: 'pi-bolt'
    })
    expect(decideApproval).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'decline', stopRunning: true })
    )
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('declines on Keep disabled', async () => {
    await renderDialog()

    await clickElement(findButton('Keep disabled'))

    expect(decideApproval).toHaveBeenCalledWith(expect.objectContaining({ decision: 'decline' }))
    expect(onApproved).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('decides nothing when closed', async () => {
    await renderDialog()

    await clickElement(document.body.querySelector('[data-slot="dialog-close"]')!)

    expect(onClose).toHaveBeenCalledOnce()
    expect(decideApproval).not.toHaveBeenCalled()
  })

  it('says a stale choice was not saved and reloads what is being approved', async () => {
    decideApproval.mockRejectedValueOnce(
      new Error("Error invoking remote method 'plugins:decideApproval': plugin_approval_stale")
    )
    reload.mockResolvedValue([
      {
        ...agentRow,
        fingerprint: 'sha256-agent-2',
        agent: { ...agentRow.agent!, commandLine: ['pi-bolt', '--newer'] }
      }
    ])
    await renderDialog()

    await clickElement(findButton('Allow agent'))

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'wasn’t saved because the plugin changed'
    )
    expect(text()).toContain('pi-bolt --newer')
    expect(onClose).not.toHaveBeenCalled()
    await clickElement(findButton('Allow agent'))
    expect(decideApproval).toHaveBeenLastCalledWith(
      expect.objectContaining({ reviewedFingerprint: 'sha256-agent-2' })
    )
  })

  it('stops offering a choice once the agent is gone', async () => {
    decideApproval.mockRejectedValueOnce(new Error('plugin_approval_unavailable'))
    reload.mockResolvedValue([])
    await renderDialog()

    await clickElement(findButton('Allow agent'))

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('wasn’t saved')
    expect(findButton('Allow agent').disabled).toBe(true)
    expect(findButton('Keep disabled').disabled).toBe(true)
  })

  it('cannot allow a program that is missing, and shows how to install it', async () => {
    await renderDialog({
      ...agentRow,
      fingerprint: null,
      problem: 'program-missing',
      agent: { ...agentRow.agent!, resolvedPath: null, install: 'brew install pi-bolt' }
    })

    expect(text()).toContain('brew install pi-bolt')
    expect(findButton('Allow agent').disabled).toBe(true)
    await clickElement(findButton('Keep disabled'))
    expect(decideApproval).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })
})
