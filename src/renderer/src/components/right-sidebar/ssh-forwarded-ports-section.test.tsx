// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortForwardEntry } from '../../../../shared/ssh-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { SshForwardedPortsSection } from './ssh-forwarded-ports-section'
import { SshPortForwardDialog, type PortForwardDialogState } from './ssh-port-forward-dialog'

const initialState = useAppStore.getInitialState()

const forward: PortForwardEntry = {
  id: 'fwd-1',
  connectionId: 'box',
  localPort: 3000,
  remoteHost: 'localhost',
  remotePort: 3000,
  label: 'web'
}
const remapped: PortForwardEntry = { ...forward, id: 'fwd-2', localPort: 13000, label: 'remapped' }

function SectionWithDialog({ canAdd }: { canAdd: boolean }): React.JSX.Element {
  const [state, setState] = useState<PortForwardDialogState>({ mode: 'closed' })
  return (
    <>
      <SshForwardedPortsSection
        owner={{ kind: 'ssh', targetId: 'box' }}
        canAdd={canAdd}
        onOpenDialog={setState}
      />
      <SshPortForwardDialog state={state} onClose={() => setState({ mode: 'closed' })} />
    </>
  )
}

function renderSection(status: 'connected' | 'disconnected', forwards: PortForwardEntry[]) {
  useAppStore.setState({
    portForwardsByConnection: { box: forwards },
    sshConnectionStates: new Map([
      ['box', { targetId: 'box', status, error: null, reconnectAttempt: 0 }]
    ])
  })
  return render(
    <TooltipProvider>
      <SectionWithDialog canAdd={status === 'connected'} />
    </TooltipProvider>
  )
}

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

describe('SSH forwards for a managed server workspace', () => {
  it("lists the host's saved forwards", () => {
    renderSection('connected', [forward])
    expect(screen.getByText('web')).toBeTruthy()
  })

  it('opens the forward dialog for the SSH host under the server', () => {
    renderSection('connected', [])
    fireEvent.click(screen.getByRole('button', { name: /Add/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('cannot add a forward while the SSH host is down', () => {
    renderSection('disconnected', [])
    expect(screen.getByRole('button', { name: /Add/ }).hasAttribute('disabled')).toBe(true)
  })

  it("opens a forward's local address on this machine, where it listens", () => {
    const openUrl = vi.fn(async () => undefined)
    Object.defineProperty(window, 'api', { value: { shell: { openUrl } }, configurable: true })
    renderSection('connected', [remapped])
    fireEvent.click(screen.getByTitle(/Open in Browser/))
    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:13000')
  })
})
