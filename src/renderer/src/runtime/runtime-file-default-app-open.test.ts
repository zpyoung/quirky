import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openRuntimeFileWithDefaultApp } from './runtime-file-default-app-open'
import {
  fsDownloadFile,
  installRuntimeFileClientEnvironment
} from './runtime-file-client-test-harness'

installRuntimeFileClientEnvironment()

const openFilePath = vi.fn()

beforeEach(() => {
  openFilePath.mockReset()
  openFilePath.mockResolvedValue(true)
  Object.assign(window.api, { shell: { openFilePath } })
})

describe('openRuntimeFileWithDefaultApp', () => {
  it('opens a file on this computer in place', async () => {
    await expect(
      openRuntimeFileWithDefaultApp({ target: { kind: 'local' }, filePath: '/repo/report.docx' })
    ).resolves.toBe(true)
    expect(openFilePath).toHaveBeenCalledWith('/repo/report.docx', 'local')
    expect(fsDownloadFile).not.toHaveBeenCalled()
  })

  it('downloads an SSH file before the OS opens the saved copy', async () => {
    fsDownloadFile.mockResolvedValue({ canceled: false, destinationPath: '/dl/report.docx' })

    await openRuntimeFileWithDefaultApp({
      target: { kind: 'local' },
      filePath: '/home/me/report.docx',
      connectionId: 'ssh-1'
    })

    expect(fsDownloadFile).toHaveBeenCalledWith({
      filePath: '/home/me/report.docx',
      connectionId: 'ssh-1'
    })
    expect(openFilePath).toHaveBeenCalledWith('/dl/report.docx', 'local')
  })

  it('opens nothing when the save dialog is cancelled', async () => {
    fsDownloadFile.mockResolvedValue({ canceled: true })

    await expect(
      openRuntimeFileWithDefaultApp({
        target: { kind: 'local' },
        filePath: '/home/me/report.docx',
        connectionId: 'ssh-1'
      })
    ).resolves.toBe(true)
    expect(openFilePath).not.toHaveBeenCalled()
  })
})
