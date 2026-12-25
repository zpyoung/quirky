import { describe, expect, it } from 'vitest'
import { downloadRuntimeFile } from './runtime-file-read-client'
import {
  fsSaveDownloadedFile,
  fsStartDownloadedFile,
  fsAppendDownloadedFileChunk,
  fsFinishDownloadedFile,
  fsCancelDownloadedFile,
  runtimeEnvironmentCall,
  installRuntimeFileClientEnvironment,
  type RuntimeRpcRequest
} from './runtime-file-client-test-harness'

installRuntimeFileClientEnvironment()

type HostFile = { bytes: Buffer; mtime: number }

const DOWNLOAD_CHUNK_BYTES = 384 * 1024

function isChunkParams(params: unknown): params is { offset: number; length: number } {
  return typeof params === 'object' && params !== null && 'offset' in params && 'length' in params
}

/** A host that opens the path afresh for every call, so each reply sees the file as it is then. */
function serveHostFile(
  initial: HostFile,
  options: { afterFirstChunk?: HostFile; duringSaveDialog?: HostFile; missingStat?: boolean } = {}
): { savedBytes: () => Buffer } {
  let file = initial
  const saved: Buffer[] = []
  const reply = (result: unknown): unknown => ({
    id: 'rpc',
    ok: true,
    result,
    _meta: { runtimeId: 'remote-runtime' }
  })
  runtimeEnvironmentCall.mockImplementation(async ({ method, params }: RuntimeRpcRequest) => {
    if (method === 'files.stat') {
      return options.missingStat
        ? {
            id: 'rpc',
            ok: false,
            error: { code: 'method_not_found', message: 'Unknown method: files.stat' },
            _meta: { runtimeId: 'remote-runtime' }
          }
        : reply({ size: file.bytes.length, isDirectory: false, mtime: file.mtime })
    }
    if (method !== 'files.readChunk' || !isChunkParams(params)) {
      throw new Error(`unexpected method ${method}`)
    }
    const { offset, length } = params
    const page = file.bytes.subarray(offset, offset + length)
    const result = {
      contentBase64: page.toString('base64'),
      bytesRead: page.length,
      eof: offset + page.length >= file.bytes.length
    }
    if (length === DOWNLOAD_CHUNK_BYTES && offset === 0) {
      file = options.afterFirstChunk ?? file
    }
    return reply(result)
  })
  fsStartDownloadedFile.mockImplementation(async () => {
    file = options.duringSaveDialog ?? file
    return { canceled: false, transferId: 'download-1', destinationPath: '/downloads/archive.zip' }
  })
  fsAppendDownloadedFileChunk.mockImplementation(
    async ({ contentBase64 }: { contentBase64: string }) => {
      saved.push(Buffer.from(contentBase64, 'base64'))
      return { ok: true }
    }
  )
  fsFinishDownloadedFile.mockResolvedValue({
    canceled: false,
    destinationPath: '/downloads/archive.zip'
  })
  fsCancelDownloadedFile.mockResolvedValue({ ok: true })
  return { savedBytes: () => Buffer.concat(saved) }
}

function downloadArchive(): ReturnType<typeof downloadRuntimeFile> {
  return downloadRuntimeFile(
    {
      target: { kind: 'environment' as const, environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/remote/repo'
    },
    '/remote/repo/archive.zip',
    'archive.zip'
  )
}

describe('runtime file client', () => {
  it('downloads remote runtime files in chunks instead of using preview content', async () => {
    fsStartDownloadedFile.mockResolvedValue({
      canceled: false,
      transferId: 'download-1',
      destinationPath: '/downloads/archive.zip'
    })
    fsAppendDownloadedFileChunk.mockResolvedValue({ ok: true })
    fsFinishDownloadedFile.mockResolvedValue({
      canceled: false,
      destinationPath: '/downloads/archive.zip'
    })
    runtimeEnvironmentCall
      .mockResolvedValueOnce({
        id: 'preflight',
        ok: true,
        result: { contentBase64: 'YWJj', bytesRead: 3, eof: false },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'stat-before',
        ok: true,
        result: { size: 4, isDirectory: false, mtime: 1 },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'chunk-1',
        ok: true,
        result: { contentBase64: 'YWJj', bytesRead: 3, eof: false },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'chunk-2',
        ok: true,
        result: { contentBase64: 'ZA==', bytesRead: 1, eof: true },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'stat-after',
        ok: true,
        result: { size: 4, isDirectory: false, mtime: 1 },
        _meta: { runtimeId: 'remote-runtime' }
      })

    await expect(
      downloadRuntimeFile(
        {
          target: { kind: 'environment' as const, environmentId: 'env-1' },
          worktreeId: 'wt-1',
          worktreePath: '/remote/repo'
        },
        '/remote/repo/archive.zip',
        'archive.zip'
      )
    ).resolves.toEqual({ canceled: false, destinationPath: '/downloads/archive.zip' })

    expect(fsStartDownloadedFile).toHaveBeenCalledWith({ suggestedName: 'archive.zip' })
    expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(1, {
      selector: 'env-1',
      method: 'files.readChunk',
      params: {
        worktree: 'id:wt-1',
        relativePath: 'archive.zip',
        offset: 0,
        length: 1
      },
      timeoutMs: 60_000
    })
    expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(2, {
      selector: 'env-1',
      method: 'files.stat',
      params: { worktree: 'id:wt-1', relativePath: 'archive.zip' },
      timeoutMs: 15_000
    })
    expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(3, {
      selector: 'env-1',
      method: 'files.readChunk',
      params: {
        worktree: 'id:wt-1',
        relativePath: 'archive.zip',
        offset: 0,
        length: 384 * 1024
      },
      timeoutMs: 60_000
    })
    expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(4, {
      selector: 'env-1',
      method: 'files.readChunk',
      params: {
        worktree: 'id:wt-1',
        relativePath: 'archive.zip',
        offset: 3,
        length: 384 * 1024
      },
      timeoutMs: 60_000
    })
    expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(5, {
      selector: 'env-1',
      method: 'files.stat',
      params: { worktree: 'id:wt-1', relativePath: 'archive.zip' },
      timeoutMs: 15_000
    })
    expect(fsAppendDownloadedFileChunk).toHaveBeenCalledTimes(2)
    expect(fsFinishDownloadedFile).toHaveBeenCalledWith({ transferId: 'download-1' })
    expect(fsCancelDownloadedFile).not.toHaveBeenCalled()
  })

  it('does not open the save dialog when the remote chunk probe fails for transport reasons', async () => {
    runtimeEnvironmentCall.mockRejectedValueOnce(new Error('connection dropped'))

    await expect(
      downloadRuntimeFile(
        {
          target: { kind: 'environment' as const, environmentId: 'env-1' },
          worktreeId: 'wt-1',
          worktreePath: '/remote/repo'
        },
        '/remote/repo/archive.zip',
        'archive.zip'
      )
    ).rejects.toThrow('connection dropped')

    expect(fsStartDownloadedFile).not.toHaveBeenCalled()
    expect(fsSaveDownloadedFile).not.toHaveBeenCalled()
  })

  it('falls back to preview content when older remote runtimes lack chunked download', async () => {
    fsSaveDownloadedFile.mockResolvedValue({
      canceled: false,
      destinationPath: '/downloads/report.txt'
    })
    runtimeEnvironmentCall
      .mockResolvedValueOnce({
        id: 'chunk-1',
        ok: false,
        error: {
          code: 'method_not_found',
          message: 'Unknown method: files.readChunk'
        },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'preview-1',
        ok: true,
        result: { content: 'hello\n', isBinary: false },
        _meta: { runtimeId: 'remote-runtime' }
      })

    await expect(
      downloadRuntimeFile(
        {
          target: { kind: 'environment' as const, environmentId: 'env-1' },
          worktreeId: 'wt-1',
          worktreePath: '/remote/repo'
        },
        '/remote/repo/report.txt',
        'report.txt'
      )
    ).resolves.toEqual({ canceled: false, destinationPath: '/downloads/report.txt' })

    expect(fsStartDownloadedFile).not.toHaveBeenCalled()
    expect(fsSaveDownloadedFile).toHaveBeenCalledWith({
      suggestedName: 'report.txt',
      content: 'hello\n',
      encoding: 'utf8'
    })
    expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(2, {
      selector: 'env-1',
      method: 'files.readPreview',
      params: { worktree: 'id:wt-1', relativePath: 'report.txt' },
      timeoutMs: 15_000
    })
    expect(fsCancelDownloadedFile).not.toHaveBeenCalled()
  })

  it('downloads a complete zero-byte recognized binary from an older remote runtime', async () => {
    fsSaveDownloadedFile.mockResolvedValue({
      canceled: false,
      destinationPath: '/downloads/empty.png'
    })
    runtimeEnvironmentCall
      .mockResolvedValueOnce({
        id: 'chunk-1',
        ok: false,
        error: {
          code: 'method_not_found',
          message: 'Unknown method: files.readChunk'
        },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'preview-1',
        ok: true,
        result: { content: '', isBinary: true, isImage: true, mimeType: 'image/png' },
        _meta: { runtimeId: 'remote-runtime' }
      })

    await expect(
      downloadRuntimeFile(
        {
          target: { kind: 'environment' as const, environmentId: 'env-1' },
          worktreeId: 'wt-1',
          worktreePath: '/remote/repo'
        },
        '/remote/repo/empty.png',
        'empty.png'
      )
    ).resolves.toEqual({ canceled: false, destinationPath: '/downloads/empty.png' })

    expect(fsStartDownloadedFile).not.toHaveBeenCalled()
    expect(fsSaveDownloadedFile).toHaveBeenCalledWith({
      suggestedName: 'empty.png',
      content: '',
      encoding: 'base64'
    })
  })

  it('asks users to update older remote runtimes when preview fallback cannot download the file', async () => {
    runtimeEnvironmentCall
      .mockResolvedValueOnce({
        id: 'chunk-1',
        ok: false,
        error: {
          code: 'method_not_found',
          message: 'Unknown method: files.readChunk'
        },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'preview-1',
        ok: false,
        error: { code: 'runtime_error', message: 'file_too_large' },
        _meta: { runtimeId: 'remote-runtime' }
      })

    await expect(
      downloadRuntimeFile(
        {
          target: { kind: 'environment' as const, environmentId: 'env-1' },
          worktreeId: 'wt-1',
          worktreePath: '/remote/repo'
        },
        '/remote/repo/archive.zip',
        'archive.zip'
      )
    ).rejects.toThrow('Remote file download requires a newer Quirky server')

    expect(fsStartDownloadedFile).not.toHaveBeenCalled()
    expect(fsSaveDownloadedFile).not.toHaveBeenCalled()
  })

  it('cancels the local temp download when a remote chunk fails', async () => {
    fsStartDownloadedFile.mockResolvedValue({
      canceled: false,
      transferId: 'download-1',
      destinationPath: '/downloads/archive.zip'
    })
    fsCancelDownloadedFile.mockResolvedValue({ ok: true })
    runtimeEnvironmentCall
      .mockResolvedValueOnce({
        id: 'preflight',
        ok: true,
        result: { contentBase64: 'YWJj', bytesRead: 3, eof: false },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'stat-before',
        ok: true,
        result: { size: 4, isDirectory: false, mtime: 1 },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockResolvedValueOnce({
        id: 'chunk-1',
        ok: true,
        result: { contentBase64: 'YWJj', bytesRead: 3, eof: false },
        _meta: { runtimeId: 'remote-runtime' }
      })
      .mockRejectedValueOnce(new Error('connection dropped'))

    await expect(
      downloadRuntimeFile(
        {
          target: { kind: 'environment' as const, environmentId: 'env-1' },
          worktreeId: 'wt-1',
          worktreePath: '/remote/repo'
        },
        '/remote/repo/archive.zip',
        'archive.zip'
      )
    ).rejects.toThrow('connection dropped')

    expect(fsCancelDownloadedFile).toHaveBeenCalledWith({ transferId: 'download-1' })
    expect(fsFinishDownloadedFile).not.toHaveBeenCalled()
  })

  it.each([
    ['rewritten at the same size', DOWNLOAD_CHUNK_BYTES * 2],
    ['truncated below the next offset', 10]
  ])('discards the download when the file is %s between chunks', async (_change, newSize) => {
    serveHostFile(
      { bytes: Buffer.alloc(DOWNLOAD_CHUNK_BYTES * 2, 'a'), mtime: 1 },
      { afterFirstChunk: { bytes: Buffer.alloc(newSize, 'b'), mtime: 2 } }
    )

    await expect(downloadArchive()).rejects.toThrow('File changed during download')

    expect(fsCancelDownloadedFile).toHaveBeenCalledWith({ transferId: 'download-1' })
    expect(fsFinishDownloadedFile).not.toHaveBeenCalled()
  })

  it('downloads the current file when it changed while the save dialog was open', async () => {
    const current = Buffer.alloc(DOWNLOAD_CHUNK_BYTES + 5, 'b')
    const host = serveHostFile(
      { bytes: Buffer.alloc(DOWNLOAD_CHUNK_BYTES * 2, 'a'), mtime: 1 },
      { duringSaveDialog: { bytes: current, mtime: 2 } }
    )

    await expect(downloadArchive()).resolves.toMatchObject({ canceled: false })

    expect(host.savedBytes().equals(current)).toBe(true)
  })

  it('still downloads in chunks from a host without files.stat', async () => {
    const bytes = Buffer.alloc(DOWNLOAD_CHUNK_BYTES + 5, 'a')
    const host = serveHostFile({ bytes, mtime: 1 }, { missingStat: true })

    await expect(downloadArchive()).resolves.toMatchObject({ canceled: false })

    expect(host.savedBytes().equals(bytes)).toBe(true)
  })
})
