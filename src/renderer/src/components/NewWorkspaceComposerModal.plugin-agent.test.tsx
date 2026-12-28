// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NewWorkspaceComposerCardProps } from './new-workspace/new-workspace-composer-card-props'

import { PI_BOLT_AGENT_ID as PI } from '../../../shared/plugins/pi-bolt-agent-id'
import { getDefaultSettings } from '../../../shared/constants'

vi.mock('@/runtime/use-switchable-harnesses', () => ({
  useSwitchableHarnesses: () => [{ agent: PI, state: 'available' }]
}))

const composer = vi.hoisted(() => ({
  recipeId: null as string | null,
  submitQuick: vi.fn(async () => {})
}))

vi.mock('@/hooks/useComposerState', () => ({
  useComposerState: () => ({
    cardProps: {
      selectedEphemeralVmRecipeId: composer.recipeId,
      selectedRepoExecutionHostId: 'local',
      selectedRepoConnectionId: null,
      detectedAgentIds: new Set(['claude']),
      projectOptions: [],
      selectedProjectId: null,
      selectedRepoIsGit: true
    },
    composerRef: { current: null },
    onComposerNodeChange: () => {},
    nameInputRef: { current: null },
    submitQuick: composer.submitQuick,
    createDisabled: false,
    selectAddedProjectRepo: () => {}
  })
}))
vi.mock('@/components/NewWorkspaceComposerCard', () => ({
  default: (
    props: Pick<NewWorkspaceComposerCardProps, 'onLaunchPickChange'> & { onCreate: () => void }
  ) => (
    <>
      <button onClick={() => props.onLaunchPickChange?.({ agent: 'chat', engine: PI })}>
        pick
      </button>
      <button onClick={props.onCreate}>create</button>
    </>
  )
}))
vi.mock('@/components/agent/AgentSettingsDialog', () => ({ default: () => null }))

import { useAppStore } from '@/store'
import NewWorkspaceComposerModal from './NewWorkspaceComposerModal'

const originalState = useAppStore.getState()

afterEach(() => {
  cleanup()
  composer.recipeId = null
  composer.submitQuick.mockClear()
  useAppStore.setState(originalState, true)
})

it('uses Pi-Bolt rather than the stored terminal choice when creating with the named default', () => {
  useAppStore.setState({
    activeModal: 'new-workspace-composer',
    settings: {
      ...getDefaultSettings('/tmp'),
      defaultTuiAgent: 'claude',
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI }
    }
  })
  render(<NewWorkspaceComposerModal />)
  fireEvent.click(screen.getByRole('button', { name: 'create' }))
  expect(composer.submitQuick).toHaveBeenCalledWith(PI, {
    setupOnly: false,
    requestedSurface: 'chat'
  })
})

describe('a plugin agent picked before a VM recipe', () => {
  it('is dropped, so the workspace is not asked to chat on it', () => {
    useAppStore.setState({ activeModal: 'new-workspace-composer', settings: null })
    const view = render(<NewWorkspaceComposerModal />)
    fireEvent.click(screen.getByRole('button', { name: 'pick' }))
    fireEvent.click(screen.getByRole('button', { name: 'create' }))
    expect(composer.submitQuick).toHaveBeenLastCalledWith(PI, {
      setupOnly: false,
      requestedSurface: 'chat'
    })

    composer.recipeId = 'recipe-1'
    view.rerender(<NewWorkspaceComposerModal />)
    fireEvent.click(screen.getByRole('button', { name: 'create' }))

    expect(composer.submitQuick).toHaveBeenLastCalledWith('claude', { setupOnly: false })
  })
})
