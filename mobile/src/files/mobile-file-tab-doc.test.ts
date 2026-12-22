import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { resolveMobileFileTabDoc } from './mobile-file-tab-doc'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l8sm7wAAAABJRU5ErkJggg=='

// Fake client that returns a canned response per RPC method.
function clientOf(byMethod: Record<string, RpcResponse>) {
  return rpcTestClient((method) => {
    const response = byMethod[method]
    if (!response) {
      throw new Error(`unexpected method ${method}`)
    }
    return response
  })
}

const WT = { worktreeId: 'wt1' }

describe('resolveMobileFileTabDoc', () => {
  it('hands video and music tabs to the same chunked player without requesting whole-file previews', async () => {
    const client = clientOf({})
    for (const [relativePath, mimeType] of [
      ['movie.MP4', 'video/mp4'],
      ['music.mp3', 'audio/mpeg']
    ]) {
      expect(await resolveMobileFileTabDoc(client, { ...WT, relativePath: relativePath! })).toEqual(
        {
          status: 'ready',
          kind: 'media',
          media: { ...WT, relativePath, mimeType }
        }
      )
    }
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it('renders a staged text diff', async () => {
    const client = clientOf({
      'git.diff': rpcOk({ kind: 'text', originalContent: 'a\n', modifiedContent: 'a\nb\n' })
    })
    const doc = await resolveMobileFileTabDoc(client, {
      ...WT,
      relativePath: 'a.ts',
      diffSource: 'staged'
    })
    expect(doc.kind).toBe('diff')
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual(['git.diff'])
  })

  it('renders an unstaged image diff from the modified bytes', async () => {
    const client = clientOf({
      'git.diff': rpcOk({
        kind: 'binary',
        originalContent: PNG_BASE64,
        modifiedContent: PNG_BASE64,
        modifiedIsBinary: true,
        isImage: true,
        mimeType: 'image/png'
      })
    })
    const doc = await resolveMobileFileTabDoc(client, {
      ...WT,
      relativePath: 'm1.png',
      diffSource: 'unstaged'
    })
    expect(doc).toEqual({
      status: 'ready',
      kind: 'image',
      dataUri: `data:image/png;base64,${PNG_BASE64}`
    })
  })

  it.each([
    [
      'an image modify whose bytes are empty (no stale fallback)',
      'm1.png',
      {
        originalContent: 'b2xk',
        modifiedContent: '',
        modifiedIsBinary: true,
        isImage: true,
        mimeType: 'image/png'
      }
    ],
    ['a non-image binary diff', 'a.bin', { modifiedContent: 'AAAA' }]
  ])('throws binary_file for %s', async (_name, relativePath, diff) => {
    const client = clientOf({ 'git.diff': rpcOk({ kind: 'binary', ...diff }) })
    await expect(
      resolveMobileFileTabDoc(client, { ...WT, relativePath, diffSource: 'unstaged' })
    ).rejects.toThrow('binary_file')
  })

  it('renders a live image preview via files.readPreview', async () => {
    const client = clientOf({
      'files.readPreview': rpcOk({ content: PNG_BASE64, isImage: true, mimeType: 'image/png' })
    })
    const doc = await resolveMobileFileTabDoc(client, { ...WT, relativePath: 'logo.png' })
    expect(doc).toEqual({
      status: 'ready',
      kind: 'image',
      dataUri: `data:image/png;base64,${PNG_BASE64}`
    })
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual(['files.readPreview'])
  })

  it('throws binary_file when readPreview returns no image bytes', async () => {
    const client = clientOf({
      'files.readPreview': rpcOk({ content: '', isImage: true, mimeType: 'image/png' })
    })
    await expect(
      resolveMobileFileTabDoc(client, { ...WT, relativePath: 'logo.png' })
    ).rejects.toThrow('binary_file')
  })

  it('renders html source via files.read', async () => {
    const client = clientOf({
      'files.read': rpcOk({ content: '<h1>hi</h1>', truncated: false, byteLength: 11 })
    })
    const doc = await resolveMobileFileTabDoc(client, { ...WT, relativePath: 'page.html' })
    expect(doc).toEqual({ status: 'ready', kind: 'html', content: '<h1>hi</h1>' })
  })

  it('renders a plain text file via files.read', async () => {
    const client = clientOf({
      'files.read': rpcOk({ content: 'hello', truncated: true, byteLength: 5 })
    })
    const doc = await resolveMobileFileTabDoc(client, { ...WT, relativePath: 'notes.txt' })
    expect(doc).toEqual({
      status: 'ready',
      kind: 'file',
      content: 'hello',
      truncated: true,
      byteLength: 5
    })
  })

  // Why: the host now caps oversized diffs with an error envelope, and a client that knows nothing
  // about the code must still surface the message instead of rendering an empty diff.
  it('propagates a host diff_too_large failure instead of rendering an empty diff', async () => {
    const client = clientOf({
      'git.diff': rpcFail(
        'This diff is too large to open over a remote connection.',
        'diff_too_large'
      )
    })
    await expect(
      resolveMobileFileTabDoc(client, { ...WT, relativePath: 'a.ts', diffSource: 'staged' })
    ).rejects.toThrow('This diff is too large to open over a remote connection.')
  })

  it('propagates the RPC error message when a read fails', async () => {
    const client = clientOf({ 'files.read': rpcFail('file_too_large', 'EIO') })
    await expect(
      resolveMobileFileTabDoc(client, { ...WT, relativePath: 'notes.txt' })
    ).rejects.toThrow('file_too_large')
  })
})
