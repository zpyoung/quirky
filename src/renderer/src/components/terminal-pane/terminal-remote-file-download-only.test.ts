import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

const { storeState, downloadFileMock, downloadFolderMock, openFilePathMock } = vi.hoisted(() => ({
  storeState: { sshConnectionStates: new Map<string, { supportsFolderDownload?: boolean }>() },
  downloadFileMock: vi.fn(),
  downloadFolderMock: vi.fn(),
  openFilePathMock: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() }
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))

import {
  downloadRemoteTerminalFile,
  downloadRemoteTerminalFolder
} from './terminal-remote-file-download-open'

const sshContext = {
  target: { kind: 'local' as const },
  worktreeId: 'wt-1',
  worktreePath: '/home/me/repo',
  connectionId: 'box'
}

beforeEach(() => {
  vi.clearAllMocks()
  storeState.sshConnectionStates = new Map()
  downloadFileMock.mockResolvedValue({ canceled: false, destinationPath: '/Users/me/run.sh' })
  downloadFolderMock.mockResolvedValue({ canceled: false, destinationPath: '/Users/me/out' })
  vi.stubGlobal('window', {
    api: {
      fs: { downloadFile: downloadFileMock, downloadFolder: downloadFolderMock },
      shell: { openFilePath: openFilePathMock, openPath: vi.fn() }
    }
  })
})

describe('remote file link download-only actions', () => {
  it('saves an SSH file without opening it', async () => {
    await downloadRemoteTerminalFile(sshContext, '/home/me/repo/run.sh')

    expect(downloadFileMock).toHaveBeenCalledWith({
      filePath: '/home/me/repo/run.sh',
      connectionId: 'box'
    })
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(openFilePathMock).not.toHaveBeenCalled()
  })

  it('reports a path that is already on this computer instead of downloading it', async () => {
    await downloadRemoteTerminalFile(
      { target: { kind: 'local' }, worktreeId: 'wt-1', worktreePath: '/home/me/repo' },
      '/home/me/repo/run.sh'
    )

    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(downloadFileMock).not.toHaveBeenCalled()
  })

  it.each([
    [true, 1, 'success'],
    [false, 0, 'error']
  ] as const)(
    'with folder transfer %s, saves or reports a folder link',
    async (supportsFolderDownload, downloads, toastKind) => {
      storeState.sshConnectionStates = new Map([['box', { supportsFolderDownload }]])

      await downloadRemoteTerminalFolder(sshContext, '/home/me/repo/out')

      expect(downloadFolderMock).toHaveBeenCalledTimes(downloads)
      expect(toast[toastKind]).toHaveBeenCalledTimes(1)
      expect(downloadFileMock).not.toHaveBeenCalled()
    }
  )
})
