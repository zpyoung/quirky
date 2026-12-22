import { createElement, type ReactNode } from 'react'
import { act } from 'react-test-renderer'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalQuickCommand } from '../../../src/shared/terminal-quick-command-types'
import type { RpcClient } from '../transport/rpc-client'
import { MAX_QUICK_COMMANDS } from '../terminal/quick-commands'
import { QuickCommandsSheet } from './QuickCommandsSheet'

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  commands: [] as TerminalQuickCommand[],
  persist: vi.fn()
}))
const command: TerminalQuickCommand = {
  id: 'command',
  label: 'Test',
  action: 'terminal-command',
  command: 'pnpm test',
  appendEnter: true,
  scope: { type: 'global' }
}

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Alert: { alert: mocks.alert },
    StyleSheet: { create: <T>(styles: T) => styles }
  })
)

vi.mock('../components/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: ReactNode }) => children
}))

vi.mock('./QuickCommandEditorForm', () => ({
  QuickCommandEditorForm: 'QuickCommandEditorForm'
}))

vi.mock('./QuickCommandsList', () => ({
  QuickCommandAgentPicker: 'QuickCommandAgentPicker',
  QuickCommandsList: 'QuickCommandsList'
}))

vi.mock('./use-quick-commands', () => ({
  useQuickCommands: () => ({
    commands: mocks.commands,
    loading: false,
    ready: true,
    error: null,
    persist: mocks.persist
  })
}))

async function mountSheet(overrides: Partial<Parameters<typeof QuickCommandsSheet>[0]> = {}) {
  const renderer = await mountTreeAsync(
    createElement(QuickCommandsSheet, {
      visible: true,
      onClose: vi.fn(),
      client: {} as RpcClient,
      repoId: 'repo-1',
      repoName: 'Repo',
      agentPromptMaxLength: null,
      onLaunch: () => true,
      ...overrides
    })
  )
  const editors = () =>
    renderer.root.findAll((node) => String(node.type) === 'QuickCommandEditorForm')
  return {
    list: () => renderer.root.find((node) => String(node.type) === 'QuickCommandsList'),
    editor: () => renderer.root.find((node) => String(node.type) === 'QuickCommandEditorForm'),
    editors
  }
}

describe('QuickCommandsSheet', () => {
  beforeEach(() => {
    mocks.alert.mockReset()
    mocks.commands = []
    mocks.persist.mockReset()
  })

  it('keeps the sheet open when a launch is rejected', async () => {
    const onClose = vi.fn()
    const onLaunch = vi.fn(() => false)
    const sheet = await mountSheet({ onClose, onLaunch })

    act(() => sheet.list().props.onLaunch(command))

    expect(onLaunch).toHaveBeenCalledWith(command)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('submits one full-list mutation for a same-frame double tap', async () => {
    const save = deferredPromise<boolean>()
    mocks.persist.mockReturnValue(save.promise)
    const sheet = await mountSheet()

    act(() => sheet.list().props.onAdd())
    const editor = sheet.editor()
    act(() => {
      editor.props.onChange({ label: 'Test' })
      editor.props.onChange({ command: 'pnpm test' })
    })
    const readyEditor = sheet.editor()
    act(() => {
      readyEditor.props.onSave()
      readyEditor.props.onSave()
    })

    expect(mocks.persist).toHaveBeenCalledTimes(1)
    await act(async () => {
      save.resolve(true)
      await save.promise
    })
  })

  it('keeps creation closed when the host command limit is reached', async () => {
    mocks.commands = Array.from({ length: MAX_QUICK_COMMANDS }, (_, index) => ({
      ...command,
      id: `command-${index}`
    }))
    const sheet = await mountSheet()

    expect(sheet.list().props.canAdd).toBe(false)
    act(() => sheet.list().props.onAdd())
    expect(sheet.editors()).toHaveLength(0)
  })

  it('shows only global commands and defaults new commands to global without a repo', async () => {
    const repoCommand: TerminalQuickCommand = {
      ...command,
      id: 'repo-command',
      scope: { type: 'repo', repoId: 'repo-1' }
    }
    mocks.commands = [command, repoCommand]
    const sheet = await mountSheet({ repoId: null, repoName: 'Folder workspace' })

    expect(sheet.list().props.globalCommands).toEqual([command])
    expect(sheet.list().props.repoCommands).toEqual([])
    act(() => sheet.list().props.onAdd())
    expect(sheet.editor().props.draft.scope).toEqual({ type: 'global' })
  })

  it('does not delete a shared command until the destructive action is confirmed', async () => {
    const sheet = await mountSheet()

    act(() => sheet.list().props.onDelete(command))
    expect(mocks.persist).not.toHaveBeenCalled()

    const actions = mocks.alert.mock.calls[0]?.[2] as
      | Array<{ style?: string; onPress?: () => void }>
      | undefined
    act(() => actions?.find((action) => action.style === 'destructive')?.onPress?.())

    expect(mocks.persist).toHaveBeenCalledTimes(1)
    expect(mocks.persist).toHaveBeenCalledWith({ type: 'delete', id: command.id })
  })
})
