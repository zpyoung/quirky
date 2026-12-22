// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/store', () => ({
  useAppStore: (select: (state: unknown) => unknown) =>
    select({ settings: { defaultAgentOpensChat: true } })
}))
vi.mock('@/components/ui/dropdown-menu', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    DropdownMenuPortal: Pass,
    DropdownMenuSubContent: Pass,
    DropdownMenuSubTrigger: Pass,
    DropdownMenuSub: ({
      children,
      onOpenChange
    }: {
      children?: ReactNode
      onOpenChange: (open: boolean) => void
    }) => {
      useEffect(() => onOpenChange(true), [onOpenChange])
      return <>{children}</>
    }
  }
})
vi.mock('@/hooks/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: () => ({ kind: 'local' })
}))
vi.mock('@/runtime/agent-cli-update-state', () => ({ useAgentCliUpdateGroup: () => undefined }))
vi.mock('@/components/status-bar/AgentCliUpdateStatusSegment', () => ({
  AgentCliUpdateRow: () => null
}))
vi.mock('@/components/agent/use-agent-launch-picker-host', () => ({
  useAgentLaunchPickerHost: () => ({
    scope: 'local',
    runtimeTarget: { kind: 'local' },
    settings: {},
    localSettings: {},
    visibleAgents: [{ id: 'claude', label: 'Claude', cmd: 'claude', homepageUrl: '' }],
    detected: new Set(['claude']),
    engines: ['claude', 'pi-bolt-p0123456789'],
    preferredEngine: 'claude',
    hostLabel: 'This Mac',
    needsServerUpdate: false,
    optionsDisabled: false
  }),
  useLaunchPickerCatalog: () => ({
    catalogOf: () => undefined,
    load: vi.fn(),
    loadSearch: vi.fn(),
    refreshing: false
  })
}))

import { NewAgentLaunchMenu } from './NewAgentLaunchMenu'

function openWithDefaultEngine(engine: string, runLaunch = vi.fn()): void {
  render(
    <TooltipProvider>
      <NewAgentLaunchMenu
        worktreeId="wt-1"
        model={{
          state: 'settled',
          rows: [
            { kind: 'chat', engine },
            { kind: 'terminal', agent: 'claude' }
          ],
          detection: {
            detectedIds: ['claude'],
            isLoading: false,
            detectionFailed: false,
            isRefreshing: false,
            needsServerUpdate: false,
            refresh: async () => ['claude']
          }
        }}
        runLaunch={runLaunch}
        onBlank={vi.fn()}
      />
    </TooltipProvider>
  )
}

afterEach(cleanup)

describe('the New agent submenu', () => {
  it('highlights Chat for a plugin default engine and launches on it', () => {
    const runLaunch = vi.fn()
    openWithDefaultEngine('pi-bolt-p0123456789', runLaunch)

    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    expect(runLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'chat', engine: 'pi-bolt-p0123456789' }),
      undefined
    )
  })

  it('still highlights Chat for a built-in default engine', () => {
    openWithDefaultEngine('claude')

    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
  })
})
