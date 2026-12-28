// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import type { DashboardCard } from '../../../../shared/dashboard-snapshot'
import { i18n } from '@/i18n/i18n'

const captured = vi.hoisted(() => ({
  props: null as null | {
    allowPiBolt?: boolean
    onValueChange: (pick: { agent: string; engine?: string; overrides?: unknown }) => void
  }
}))

vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: (props: NonNullable<typeof captured.props>) => {
    captured.props = props
    return (
      <div>
        <button
          onClick={() =>
            props.onValueChange({
              agent: 'chat',
              engine: PI_BOLT_AGENT_ID,
              overrides: { model: 'pi-model' }
            })
          }
        >
          pi-bolt
        </button>
        <button onClick={() => props.onValueChange({ agent: 'chat', engine: 'other-p0123456789' })}>
          other-engine
        </button>
        <button onClick={() => props.onValueChange({ agent: 'codex' })}>codex</button>
      </div>
    )
  }
}))

import { DashboardAgentLaunchPicker } from './DashboardAgentLaunchPicker'

function card(overrides: Partial<DashboardCard> = {}): DashboardCard {
  return {
    paneKey: 'pane-1',
    ptyId: 'pty-1',
    agentType: 'codex',
    bucket: 'working',
    dotState: 'working',
    task: 'Ship it',
    repoId: 'repo-1',
    worktreeId: 'worktree-1',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    repoName: 'Quirky',
    worktreeName: 'Dashboard',
    executionHostId: 'runtime:hub-1',
    startedAt: 1,
    finishedAt: null,
    stateChangedAt: 1,
    unseen: false,
    ...overrides
  } as DashboardCard
}

describe('DashboardAgentLaunchPicker', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
    localStorage.clear()
    captured.props = null
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('offers Pi-Bolt only when the workspace host can run it', () => {
    render(
      <DashboardAgentLaunchPicker
        card={card()}
        available={['codex']}
        piBoltLaunchable
        onLaunch={vi.fn()}
      />
    )

    expect(captured.props?.allowPiBolt).toBe(true)
  })

  it('does not offer Pi-Bolt when the workspace host cannot run it', () => {
    render(<DashboardAgentLaunchPicker card={card()} available={['codex']} onLaunch={vi.fn()} />)

    expect(captured.props?.allowPiBolt).toBe(false)
  })

  it('launches a Pi-Bolt pick as a chat in the card workspace', () => {
    const onLaunch = vi.fn()
    render(
      <DashboardAgentLaunchPicker
        card={card()}
        available={['codex']}
        piBoltLaunchable
        onLaunch={onLaunch}
      />
    )

    fireEvent.click(screen.getByText('pi-bolt'))

    expect(onLaunch).toHaveBeenCalledWith({
      worktreeId: 'worktree-1',
      executionHostId: 'runtime:hub-1',
      agent: 'chat',
      engine: PI_BOLT_AGENT_ID,
      launchOverrides: { model: 'pi-model' }
    })
  })

  it('opens nothing for a chat pick on any other engine', () => {
    const onLaunch = vi.fn()
    render(
      <DashboardAgentLaunchPicker
        card={card()}
        available={['codex']}
        piBoltLaunchable
        onLaunch={onLaunch}
      />
    )

    fireEvent.click(screen.getByText('other-engine'))

    expect(onLaunch).not.toHaveBeenCalled()
  })

  it('still launches terminal agents as before', () => {
    const onLaunch = vi.fn()
    render(
      <DashboardAgentLaunchPicker
        card={card()}
        available={['codex']}
        piBoltLaunchable
        onLaunch={onLaunch}
      />
    )

    fireEvent.click(screen.getByText('codex'))

    expect(onLaunch).toHaveBeenCalledWith({
      worktreeId: 'worktree-1',
      executionHostId: 'runtime:hub-1',
      agent: 'codex',
      launchOverrides: undefined
    })
  })
})
