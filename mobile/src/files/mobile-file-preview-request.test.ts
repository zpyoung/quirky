import { describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import {
  createMobileFilePreviewRequest,
  formatPreviewByteLength,
  loadMobileFilePreview,
  saveMobileTerminalArtifactPreview
} from './mobile-file-preview-request'
import {
  normalizeMobileFilePreviewResult,
  previewErrorFromRefusal
} from './mobile-file-preview-response'
import { RPC_INCOMPATIBLE_REPLY_CODE } from '../transport/rpc-incompatible-reply-error'

type ArtifactSource = Extract<
  Parameters<typeof saveMobileTerminalArtifactPreview>[1],
  { source: 'terminalArtifact' }
>

const artifact = (extra: Partial<ArtifactSource> = {}): ArtifactSource => ({
  source: 'terminalArtifact',
  worktreeId: 'wt-1',
  absolutePath: '/tmp/result.json',
  grantId: 'grant-1',
  ...extra
})
/** The artifact as a terminal link names it, which is what a grant refresh resolves again. */
const linked = () =>
  artifact({ terminalHandle: 'term-1', pathText: 'result.json', cwd: '/tmp/run' })

const refused = (message: string) => rpcFail(message)
const read = (content: string) => rpcOk({ content, truncated: false, byteLength: content.length })
const regranted = (absolutePath = '/tmp/result.json', extra: Record<string, unknown> = {}) =>
  rpcOk({
    worktree: 'wt-1',
    relativePath: null,
    absolutePath,
    exists: true,
    isDirectory: false,
    openTarget: { kind: 'absolute-file', absolutePath, grantId: 'grant-2', ...extra }
  })
const grantParams = (grantId: string, extra: Record<string, unknown> = {}) => ({
  worktree: 'id:wt-1',
  absolutePath: '/tmp/result.json',
  grantId,
  ...extra
})

const OLD = '{"ok":true}'
const DRAFT = '{"ok":false}'
const RELOAD_BEFORE_SAVING = {
  status: 'error',
  message: 'Reload preview before saving',
  reconnect: false
}

describe('mobile-file-preview-request', () => {
  it('prepares a media descriptor without asking the host to buffer a whole file', async () => {
    const client = rpcTestClient([])
    await expect(loadMobileFilePreview(client, 'folder-project', 'movie.mp4')).resolves.toEqual({
      status: 'ready',
      kind: 'media',
      media: { worktreeId: 'folder-project', relativePath: 'movie.mp4', mimeType: 'video/mp4' }
    })
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it.each([
    ['assets/logo.png', 'files.readPreview'],
    ['docs/readme.md', 'files.read'],
    ['public/index.html', 'files.read']
  ])('reads %s with %s', (relativePath, method) => {
    expect(createMobileFilePreviewRequest('wt-1', relativePath)).toEqual({
      method,
      params: { worktree: 'id:wt-1', relativePath }
    })
  })

  it('loads images through readPreview and never calls files.open', async () => {
    const client = rpcTestClient([
      rpcOk({ content: 'aW1hZ2U=', isBinary: true, isImage: true, mimeType: 'image/png' })
    ])

    await expect(loadMobileFilePreview(client, 'wt-1', 'assets/logo.png')).resolves.toEqual({
      status: 'ready',
      kind: 'image',
      dataUri: 'data:image/png;base64,aW1hZ2U='
    })
    expect(client.sendRequest.mock.calls).toEqual([
      ['files.readPreview', { worktree: 'id:wt-1', relativePath: 'assets/logo.png' }]
    ])
  })

  it('loads terminal artifacts through grant-scoped artifact RPCs', async () => {
    const client = rpcTestClient([read(OLD)])

    await expect(loadMobileFilePreview(client, artifact())).resolves.toMatchObject({
      status: 'ready',
      kind: 'text',
      content: OLD
    })

    expect(client.sendRequest.mock.calls).toEqual([
      ['files.readTerminalArtifact', grantParams('grant-1')]
    ])
  })

  it('refreshes an expired terminal artifact grant and retries the read once', async () => {
    const client = rpcTestClient([refused('terminal_file_grant_expired'), regranted(), read(OLD)])
    const onTerminalArtifactSourceRefreshed = vi.fn()

    await expect(
      loadMobileFilePreview(client, linked(), undefined, {
        onTerminalArtifactSourceRefreshed,
        isCurrent: () => true
      })
    ).resolves.toMatchObject({ status: 'ready', kind: 'text', content: OLD })

    expect(client.sendRequest.mock.calls).toEqual([
      ['files.readTerminalArtifact', grantParams('grant-1')],
      [
        'files.resolveTerminalPath',
        { worktree: 'id:wt-1', pathText: 'result.json', cwd: '/tmp/run', terminal: 'term-1' }
      ],
      ['files.readTerminalArtifact', grantParams('grant-2')]
    ])
    expect(onTerminalArtifactSourceRefreshed).toHaveBeenCalledWith({
      ...linked(),
      grantId: 'grant-2'
    })
  })

  it('refreshes a stale terminal artifact grant and retries the read once', async () => {
    const client = rpcTestClient([refused('terminal_file_grant_stale'), regranted(), read(OLD)])

    await expect(
      loadMobileFilePreview(client, artifact({ terminalHandle: 'term-1' }))
    ).resolves.toMatchObject({ status: 'ready', kind: 'text', content: OLD })

    expect(client.sendRequest).toHaveBeenNthCalledWith(2, 'files.resolveTerminalPath', {
      worktree: 'id:wt-1',
      pathText: '/tmp/result.json',
      terminal: 'term-1'
    })
  })

  it('refreshes a native-chat artifact grant with the same transcript provenance', async () => {
    const absolutePath = '/Users/ada/quirky-plans/result.html'
    const pathText = '~/quirky-plans/result.html'
    const nativeChatContext = { tabId: 'tab-1', sessionId: 'session-1' }
    const client = rpcTestClient([
      refused('terminal_file_grant_expired'),
      regranted(absolutePath, { readOnly: true }),
      read('<h1>Result</h1>')
    ])
    const onTerminalArtifactSourceRefreshed = vi.fn()

    await loadMobileFilePreview(
      client,
      artifact({ absolutePath, pathText, nativeChatContext }),
      undefined,
      { onTerminalArtifactSourceRefreshed }
    )

    expect(client.sendRequest).toHaveBeenNthCalledWith(2, 'files.resolveTerminalPath', {
      worktree: 'id:wt-1',
      pathText,
      nativeChatContext
    })
    expect(onTerminalArtifactSourceRefreshed).toHaveBeenCalledWith(
      expect.objectContaining({ grantId: 'grant-2', readOnly: true })
    )
  })

  it.each([
    ['terminal_file_grant_expired'],
    ['terminal_file_grant_mismatch'],
    ['terminal_file_grant_stale']
  ])(
    'does not refresh a %s terminal artifact grant when disabled for a dirty editor',
    async (error) => {
      const client = rpcTestClient([refused(error)])

      await expect(
        loadMobileFilePreview(client, artifact(), undefined, { refreshGrant: false })
      ).resolves.toEqual(RELOAD_BEFORE_SAVING)

      expect(client.sendRequest.mock.calls).toEqual([
        ['files.readTerminalArtifact', grantParams('grant-1')]
      ])
    }
  )

  it('saves terminal artifacts through the same exact-path grant', async () => {
    const client = rpcTestClient([rpcOk({ ok: true })])

    await expect(saveMobileTerminalArtifactPreview(client, linked(), DRAFT)).resolves.toEqual({
      status: 'saved'
    })

    expect(client.sendRequest).toHaveBeenCalledWith(
      'files.writeTerminalArtifact',
      grantParams('grant-1', { content: DRAFT })
    )
  })

  it('does not send writes for read-only native-chat artifacts', async () => {
    const client = rpcTestClient([])

    await expect(
      saveMobileTerminalArtifactPreview(client, artifact({ readOnly: true }), '<h1>Changed</h1>')
    ).resolves.toMatchObject({ status: 'error' })
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it('does not refresh and retry a failed terminal artifact save without a base content check', async () => {
    const client = rpcTestClient([refused('terminal_file_grant_mismatch')])

    await expect(saveMobileTerminalArtifactPreview(client, linked(), DRAFT)).resolves.toEqual(
      RELOAD_BEFORE_SAVING
    )

    expect(client.sendRequest.mock.calls).toEqual([
      ['files.writeTerminalArtifact', grantParams('grant-1', { content: DRAFT })]
    ])
  })

  it('refreshes an expired terminal artifact grant and retries save when the file still matches the base content', async () => {
    const client = rpcTestClient([
      refused('terminal_file_grant_expired'),
      regranted(),
      read(OLD),
      rpcOk({ ok: true })
    ])
    const onTerminalArtifactSourceRefreshed = vi.fn()

    await expect(
      saveMobileTerminalArtifactPreview(client, linked(), DRAFT, {
        baseContent: OLD,
        onTerminalArtifactSourceRefreshed
      })
    ).resolves.toEqual({ status: 'saved' })

    expect(client.sendRequest.mock.calls).toEqual([
      ['files.readTerminalArtifact', grantParams('grant-1')],
      [
        'files.resolveTerminalPath',
        { worktree: 'id:wt-1', pathText: 'result.json', cwd: '/tmp/run', terminal: 'term-1' }
      ],
      ['files.readTerminalArtifact', grantParams('grant-2')],
      ['files.writeTerminalArtifact', grantParams('grant-2', { content: DRAFT })]
    ])
    expect(onTerminalArtifactSourceRefreshed).toHaveBeenCalledWith({
      ...linked(),
      grantId: 'grant-2'
    })
  })

  /** A save whose first verification read is refused and then re-granted, ending in `reply`. */
  function saveAfterRegrant(reply: ReturnType<typeof rpcOk> | ReturnType<typeof rpcFail>) {
    const client = rpcTestClient([refused('terminal_file_grant_stale'), regranted(), reply])
    const onTerminalArtifactSourceRefreshed = vi.fn()
    const saved = saveMobileTerminalArtifactPreview(
      client,
      artifact({ terminalHandle: 'term-1' }),
      DRAFT,
      { baseContent: OLD, onTerminalArtifactSourceRefreshed }
    )
    const writes = () =>
      client.sendRequest.mock.calls.filter(([method]) => method === 'files.writeTerminalArtifact')
    return { client, saved, writes, onTerminalArtifactSourceRefreshed }
  }

  it('keeps the dirty draft when a refreshed terminal artifact save finds changed remote content', async () => {
    const save = saveAfterRegrant(read('{"ok":"changed"}'))

    await expect(save.saved).resolves.toEqual({
      status: 'error',
      message: 'File changed on desktop. Reload preview before saving',
      reconnect: false
    })
    expect(save.client.sendRequest).toHaveBeenCalledTimes(3)
    expect(save.writes()).toEqual([])
    expect(save.onTerminalArtifactSourceRefreshed).not.toHaveBeenCalled()
  })

  it('reports a failed refreshed artifact read instead of treating it as changed desktop content', async () => {
    const save = saveAfterRegrant(refused('provider unavailable'))

    await expect(save.saved).resolves.toEqual({
      status: 'error',
      message: 'Unable to reach the desktop filesystem',
      reconnect: true
    })
    expect(save.client.sendRequest).toHaveBeenCalledTimes(3)
    expect(save.writes()).toEqual([])
  })

  it('names the unreadable reply on a refreshed artifact read instead of treating it as changed desktop content', async () => {
    const save = saveAfterRegrant(rpcOk({ truncated: false, byteLength: 11 }))

    await expect(save.saved).rejects.toMatchObject({
      code: RPC_INCOMPATIBLE_REPLY_CODE,
      method: 'files.readTerminalArtifact'
    })
    expect(save.client.sendRequest).toHaveBeenCalledTimes(3)
    expect(save.writes()).toEqual([])
  })

  it('does not retry a dirty save when grant refresh resolves to a different artifact', async () => {
    const client = rpcTestClient([refused('terminal_file_grant_expired'), regranted('/tmp/b.json')])
    const onTerminalArtifactSourceRefreshed = vi.fn()

    await expect(
      saveMobileTerminalArtifactPreview(
        client,
        artifact({
          absolutePath: '/tmp/a.json',
          terminalHandle: 'term-1',
          pathText: '/tmp/link.json'
        }),
        DRAFT,
        { baseContent: OLD, onTerminalArtifactSourceRefreshed }
      )
    ).resolves.toEqual(RELOAD_BEFORE_SAVING)

    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    expect(onTerminalArtifactSourceRefreshed).not.toHaveBeenCalled()
  })

  it.each([
    ['missing isBinary', { content: 'aW1hZ2U=', isImage: true, mimeType: 'image/png' }],
    ['missing isImage', { content: 'aW1hZ2U=', isBinary: true, mimeType: 'image/png' }],
    ['missing mimeType', { content: 'aW1hZ2U=', isBinary: true, isImage: true }],
    ['empty content', { content: '', isBinary: true, isImage: true, mimeType: 'image/png' }]
  ])('rejects invalid image preview results: %s', (_label, result) => {
    expect(normalizeMobileFilePreviewResult('assets/logo.png', result)).toEqual({
      status: 'error',
      message: 'Binary preview unavailable',
      reconnect: false
    })
  })

  it.each([
    ['README.md', 'markdown', '# Hi', false, 4],
    ['index.html', 'html', '<h1>Hi</h1>', false, 11],
    ['src/app.ts', 'text', 'const a = 1', true, 700_000]
  ])('normalizes a %s read as %s', (path, kind, content, truncated, byteLength) => {
    expect(normalizeMobileFilePreviewResult(path, { content, truncated, byteLength })).toEqual({
      status: 'ready',
      kind,
      content,
      truncated,
      byteLength
    })
  })

  it('normalizes an empty read', () => {
    expect(
      normalizeMobileFilePreviewResult('empty.txt', {
        content: '',
        truncated: false,
        byteLength: 0
      })
    ).toEqual({ status: 'empty', kind: 'text' })
  })

  it.each([
    ['binary_file', 'Binary preview unavailable', false],
    ['file_too_large', 'File too large for mobile preview', false],
    ['ENOENT: no such file or directory', 'File not found', false],
    [
      'Remote connection dropped. Click Reconnect on the SSH target before retrying.',
      'Unable to reach the desktop filesystem',
      true
    ],
    ['provider unavailable', 'Unable to reach the desktop filesystem', true],
    ['terminal_file_grant_stale', 'Reload preview before saving', false],
    ['permission denied', 'Unable to load preview', false]
  ])('maps preview failure %s', (message, expected, reconnect) => {
    expect(previewErrorFromRefusal(refused(message).error)).toEqual({
      status: 'error',
      message: expected,
      reconnect
    })
  })

  it('formats truncation byte counts for the UI note', () => {
    expect(formatPreviewByteLength(512)).toBe('512 B')
    expect(formatPreviewByteLength(4096)).toBe('4 KB')
    expect(formatPreviewByteLength(1_572_864)).toBe('1.5 MB')
  })
})
