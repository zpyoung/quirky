import { describe, expect, it } from 'vitest'
import { buildDocPreviewDocumentIdentity } from './doc-preview-document-identity'

describe('buildDocPreviewDocumentIdentity', () => {
  it('splits a workspace-relative path into a dimmable directory and a filename', () => {
    expect(
      buildDocPreviewDocumentIdentity({
        filePath: '/repo/docs/reports/index.html',
        worktreeRoot: '/repo',
        hostLabel: 'Studio Mac mini'
      })
    ).toEqual({
      absolutePath: '/repo/docs/reports/index.html',
      directoryPrefix: 'docs/reports/',
      fileName: 'index.html',
      hostLabel: 'Studio Mac mini'
    })
  })

  it('leaves the directory empty for a document at the workspace root', () => {
    const identity = buildDocPreviewDocumentIdentity({
      filePath: '/repo/index.html',
      worktreeRoot: '/repo',
      hostLabel: null
    })

    expect(identity.directoryPrefix).toBe('')
    expect(identity.fileName).toBe('index.html')
  })

  // Why: an SSH preview of a file outside the workspace has no relative form, and a bare filename
  // would strip the only context the reader has for where it came from.
  it('falls back to the absolute path when the file sits outside the workspace', () => {
    const identity = buildDocPreviewDocumentIdentity({
      filePath: '/elsewhere/notes/report.html',
      worktreeRoot: '/repo',
      hostLabel: 'build-box'
    })

    expect(identity.directoryPrefix).toBe('/elsewhere/notes/')
    expect(identity.fileName).toBe('report.html')
  })

  it('carries an unknown owner through as null so the chip can drop the host pill', () => {
    expect(
      buildDocPreviewDocumentIdentity({
        filePath: '/repo/a.html',
        worktreeRoot: null,
        hostLabel: null
      }).hostLabel
    ).toBeNull()
  })
})
