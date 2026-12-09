import { beforeEach, describe, expect, it, vi } from 'vitest'

const { successToastMock, warningToastMock } = vi.hoisted(() => ({
  successToastMock: vi.fn(),
  warningToastMock: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { success: successToastMock, warning: warningToastMock }
}))

import type { BrowserCookieImportSummary } from '../../../shared/browser-workspace-types'
import { emitBrowserCookieImportToast } from './browser-cookie-import-toast'

const summary: BrowserCookieImportSummary = {
  totalCookies: 3,
  importedCookies: 3,
  skippedCookies: 0,
  domains: ['example.com']
}

const localExecution = {
  executionHostLabel: 'Local Mac',
  executionMachine: 'client' as const,
  executionRemoteEnvironment: false
}

const clientHostedExecution = {
  executionHostLabel: 'm4 air',
  executionMachine: 'client' as const,
  executionRemoteEnvironment: true
}

const remoteExecution = {
  executionHostLabel: 'Remote Mac',
  executionMachine: 'remote' as const,
  executionRemoteEnvironment: true
}

describe('emitBrowserCookieImportToast', () => {
  beforeEach(() => {
    successToastMock.mockReset()
    warningToastMock.mockReset()
  })

  it('shows a plain success toast when the import has nothing to add', () => {
    emitBrowserCookieImportToast(summary, 'Imported 3 cookies.', localExecution)

    expect(successToastMock).toHaveBeenCalledExactlyOnceWith('Imported 3 cookies.', {
      duration: undefined
    })
    expect(warningToastMock).not.toHaveBeenCalled()
  })

  it('keeps the imported count as the title and folds every note into one toast', () => {
    emitBrowserCookieImportToast(
      { ...summary, skippedCookies: 3, googleCookiesSkipped: 2, partitionSkippedCookies: 1 },
      'Imported 3 cookies.',
      remoteExecution
    )

    expect(successToastMock).not.toHaveBeenCalled()
    expect(warningToastMock).toHaveBeenCalledExactlyOnceWith('Imported 3 cookies.', {
      description: expect.stringContaining('Remote Mac'),
      classNames: { description: 'whitespace-pre-line' },
      duration: 12000
    })
    const description: string = warningToastMock.mock.calls[0]?.[1].description
    expect(description.split('\n')).toHaveLength(3)
  })

  it('leaves the import a success when only Google cookies were withheld', () => {
    emitBrowserCookieImportToast(
      { ...summary, skippedCookies: 2, googleCookiesSkipped: 2 },
      'Imported 3 cookies.',
      clientHostedExecution
    )

    expect(warningToastMock).not.toHaveBeenCalled()
    expect(successToastMock).toHaveBeenCalledExactlyOnceWith(
      'Imported 3 cookies.',
      expect.objectContaining({ duration: 12000 })
    )
  })

  it('leads with the decryption warning when nothing was imported', () => {
    emitBrowserCookieImportToast(
      {
        ...summary,
        importedCookies: 0,
        skippedCookies: 3,
        warning: { code: 'cookies-undecryptable', failedCookies: 3, reason: 'unknown' }
      },
      'Imported 0 cookies.',
      localExecution
    )

    expect(successToastMock).not.toHaveBeenCalled()
    expect(warningToastMock).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('could not be decrypted'),
      expect.objectContaining({ duration: 12000 })
    )
  })

  it('counts skipped cookies on the title when no warning explains them', () => {
    emitBrowserCookieImportToast(
      { ...summary, skippedCookies: 1 },
      'Imported 3 cookies.',
      localExecution
    )

    expect(successToastMock).toHaveBeenCalledExactlyOnceWith(
      'Imported 3 cookies. 1 cookies skipped.',
      { duration: undefined }
    )
  })
})
