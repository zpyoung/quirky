import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RuntimeNotifier } from '../runtime/runtime-notifier-contract'

const { ipcMain } = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return { ipcMain: new EventEmitter() }
})
vi.mock('electron', () => ({ ipcMain }))
vi.mock('../ipc/worktree-change-invalidators', () => ({ runWorktreeChangeInvalidators: vi.fn() }))
vi.mock('../ipc/worktree-base-directory-watcher', () => ({
  scheduleCurrentWorktreeBaseDirectoryWatcherSync: vi.fn()
}))
vi.mock('./renderer-document-navigation', () => ({ registerRendererDocumentNavigation: vi.fn() }))
vi.mock('./session-tab-close-request-relay', () => ({
  requestSessionTabCloseFromRenderer: vi.fn()
}))
vi.mock('./terminal-tab-close-request-relay', () => ({
  requestTerminalTabCloseFromRenderer: vi.fn()
}))

import { registerRuntimeWindowLifecycle } from './runtime-window-lifecycle'

function attachNotifier(id = 1) {
  const send = vi.fn()
  const attached: { notifier: RuntimeNotifier | null } = { notifier: null }
  let destroyed = false
  const webContents = { id: 7, isDestroyed: () => destroyed, send, on: vi.fn() }
  const mainWindow = {
    id,
    isDestroyed: () => destroyed,
    on: vi.fn(),
    get webContents() {
      if (destroyed) {
        throw new Error('Object has been destroyed')
      }
      return webContents
    }
  }
  const runtime = {
    attachWindow: vi.fn(),
    markGraphReloadFailed: vi.fn(),
    setNotifier: (next: RuntimeNotifier | null) => {
      attached.notifier = next
    }
  }
  registerRuntimeWindowLifecycle(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only reads id, isDestroyed, on and webContents.
    mainWindow as unknown as BrowserWindow,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only calls the stubbed runtime members.
    runtime as unknown as QuirkyRuntimeService
  )
  if (!attached.notifier) {
    throw new Error('runtime notifier was not attached')
  }
  return {
    notifier: attached.notifier,
    send,
    webContents,
    destroy: () => {
      destroyed = true
    }
  }
}

describe('runtime window file-open notifications', () => {
  it('omits navigation when the caller sent none (legacy switch)', () => {
    const { notifier, send } = attachNotifier()

    notifier.openFile?.('wt-1', '/repo/a.ts', 'a.ts', undefined)
    notifier.openDiff?.('wt-1', '/repo/a.ts', 'a.ts', true, undefined)

    expect(send).toHaveBeenCalledWith('ui:openFileFromMobile', {
      worktreeId: 'wt-1',
      filePath: '/repo/a.ts',
      relativePath: 'a.ts',
      runtimeEnvironmentId: undefined
    })
    expect(send).toHaveBeenCalledWith('ui:openDiffFromMobile', {
      worktreeId: 'wt-1',
      filePath: '/repo/a.ts',
      relativePath: 'a.ts',
      staged: true,
      runtimeEnvironmentId: undefined
    })
    for (const [, payload] of send.mock.calls) {
      expect(payload).not.toHaveProperty('navigation')
      expect(payload).not.toHaveProperty('position')
    }
  })

  it('adds position only when requested', () => {
    const { notifier, send } = attachNotifier()
    notifier.openFile?.('wt-1', '/repo/a.ts', 'a.ts', 'host-1', 'caller', { line: 12, column: 5 })
    expect(send).toHaveBeenCalledWith('ui:openFileFromMobile', {
      worktreeId: 'wt-1',
      filePath: '/repo/a.ts',
      relativePath: 'a.ts',
      runtimeEnvironmentId: 'host-1',
      navigation: 'caller',
      position: { line: 12, column: 5 }
    })
  })

  it('forwards an explicit navigation target to the renderer', () => {
    const { notifier, send } = attachNotifier()

    notifier.openFile?.('wt-1', '/repo/a.ts', 'a.ts', undefined, 'all')
    notifier.openDiff?.('wt-1', '/repo/a.ts', 'a.ts', false, undefined, 'caller')

    expect(send).toHaveBeenCalledWith(
      'ui:openFileFromMobile',
      expect.objectContaining({ navigation: 'all' })
    )
    expect(send).toHaveBeenCalledWith(
      'ui:openDiffFromMobile',
      expect.objectContaining({ navigation: 'caller' })
    )
  })
})

it('lets the replacement renderer answer while a closed window has a pending request', async () => {
  vi.useFakeTimers()
  try {
    const old = attachNotifier()
    const stale = old.notifier.revealTerminalSession?.('old-worktree', { ptyId: 'pty-1' })
    const staleRejected = expect(stale).rejects.toThrow('Terminal reveal timed out')
    old.destroy()

    const current = attachNotifier(2)
    const reveal = current.notifier.revealTerminalSession?.('new-worktree', { ptyId: 'pty-2' })
    const [, { requestId }] = current.send.mock.calls[0]
    ipcMain.emit(
      'terminal:tabCreateReply',
      { sender: current.webContents },
      {
        requestId,
        tabId: 'new-tab'
      }
    )
    await expect(reveal).resolves.toMatchObject({ tabId: 'new-tab' })
    await vi.advanceTimersByTimeAsync(10_000)
    await staleRejected
  } finally {
    ipcMain.removeAllListeners()
    vi.useRealTimers()
  }
})

describe('runtime window worktree notifications', () => {
  it('skips the window that made the change and tells it about any other', () => {
    const { notifier, send } = attachNotifier()

    notifier.worktreesChanged('repo-1', undefined, {
      invalidateGitScans: false,
      originWebContentsId: 7
    })
    expect(send).not.toHaveBeenCalled()
    notifier.worktreesChanged('repo-1', undefined, {
      invalidateGitScans: false,
      originWebContentsId: 8
    })
    expect(send).toHaveBeenCalledWith('worktrees:changed', { repoId: 'repo-1' })
  })
})

describe('runtime notifier plugin approval', () => {
  it('asks the renderer without showing or focusing the window', () => {
    // The window stub has no show or focus, so calling either would throw.
    const { notifier, send } = attachNotifier()
    const request = { pluginKey: 'lab.pibolt', subject: { kind: 'agent', id: 'pi-bolt' } } as const

    notifier.openPluginApproval?.(request)
    expect(send).toHaveBeenCalledWith('ui:openPluginApproval', request)
  })
})
