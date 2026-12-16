import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))

import {
  CHAT_RELEASE_ENVELOPE_FORMAT,
  canonicalChatReleaseManifestBytes,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'
import { chatReleaseUrl } from './chat-release-protocol'
import { ChatReleaseService, type ChatReleaseServiceDeps } from './chat-release-service'

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

type Signer = { privateKey: KeyObject; publicPem: string }

function newSigner(): Signer {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return { privateKey, publicPem }
}

function envelopeFor(signer: Signer, version: string) {
  const entry = Buffer.from(`export const version = '${version}'`)
  const style = Buffer.from(`.chat-${version.replaceAll('.', '-')}{}`)
  const manifest: ChatReleaseManifest = {
    schema: 1,
    id: 'quirky.chat',
    version,
    contract: 1,
    entry: 'chat.mjs',
    styles: ['chat.css'],
    files: {
      'chat.mjs': { sha256: sha256Hex(entry), bytes: entry.length },
      'chat.css': { sha256: sha256Hex(style), bytes: style.length }
    },
    requires: { react: ['*'] },
    builtAt: '2026-12-15T10:00:00.000Z'
  }
  const signature = sign(null, canonicalChatReleaseManifestBytes(manifest), signer.privateKey)
  return {
    format: CHAT_RELEASE_ENVELOPE_FORMAT,
    manifest,
    signature: signature.toString('base64'),
    files: { 'chat.mjs': entry.toString('base64'), 'chat.css': style.toString('base64') }
  }
}

describe('ChatReleaseService', () => {
  let dir: string
  let root: string
  let signer: Signer
  let reload: Mock<() => void>
  let breadcrumbs: [string, Record<string, string | number>][]

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'chat-release-service-'))
    root = join(dir, 'chat-releases')
    signer = newSigner()
    reload = vi.fn<() => void>()
    breadcrumbs = []
  })

  afterEach(async () => {
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })

  function createService(overrides: Partial<ChatReleaseServiceDeps> = {}): ChatReleaseService {
    const service = new ChatReleaseService({
      root,
      isPackaged: false,
      env: { QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: signer.publicPem },
      log: () => {},
      recordBreadcrumb: (name, data) => breadcrumbs.push([name, data]),
      ...overrides
    })
    service.setWindowReloader(reload)
    return service
  }

  async function writeEnvelope(version: string): Promise<string> {
    const path = join(dir, `chat-${version}.qcr`)
    await writeFile(path, JSON.stringify(envelopeFor(signer, version)))
    return path
  }

  async function install(service: ChatReleaseService, version: string): Promise<string> {
    const status = await service.installFromFile(await writeEnvelope(version))
    const releaseId = status.candidate?.releaseId
    if (!releaseId) {
      throw new Error('expected a candidate')
    }
    return releaseId
  }

  async function activate(service: ChatReleaseService, version: string): Promise<string> {
    const releaseId = await install(service, version)
    await service.beginTrial(releaseId)
    await service.confirmTrial(releaseId)
    return releaseId
  }

  async function persistedState(): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(join(root, 'state.json'), 'utf8'))
  }

  it('starts on the bundled release with no update source', async () => {
    const status = await createService().getStatus()
    expect(status).toMatchObject({
      effective: null,
      candidate: null,
      trial: null,
      rollbackTarget: null,
      updateSource: 'none',
      checking: false,
      recoveryMode: false
    })
  })

  describe('install and trial', () => {
    it('installs a signed envelope as a candidate with scheme urls', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      const { candidate } = await service.getStatus()
      expect(candidate).toEqual({
        releaseId,
        version: '1.0.0',
        url: chatReleaseUrl(releaseId, 'chat.mjs'),
        styles: [chatReleaseUrl(releaseId, 'chat.css')],
        requires: { react: ['*'] }
      })
    })

    it('rejects an untrusted envelope without writing a release', async () => {
      const service = createService({ env: {} })
      await expect(service.installFromFile(await writeEnvelope('1.0.0'))).rejects.toThrow(
        /untrusted-signature/
      )
      await expect(readdir(join(root, 'releases'))).rejects.toThrow()
    })

    it('rejects an envelope file over the size cap before parsing it', async () => {
      const service = createService()
      const path = join(dir, 'huge.qcr')
      await writeFile(path, Buffer.alloc(33 * 1024 * 1024, 0x20))
      await expect(service.installFromFile(path)).rejects.toThrow(/too-large/)
    })

    it('renders the trial release as effective until it is confirmed', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      const trialing = await service.beginTrial(releaseId)
      expect(trialing.trial).toEqual({ releaseId, version: '1.0.0' })
      expect(trialing.effective?.releaseId).toBe(releaseId)
      const confirmed = await service.confirmTrial(releaseId)
      expect(confirmed.trial).toBeNull()
      expect(confirmed.candidate).toBeNull()
      expect(confirmed.effective?.releaseId).toBe(releaseId)
      expect(confirmed.rollbackTarget).toBe('bundled')
    })

    it('refuses a trial for a release that is not the candidate', async () => {
      const service = createService()
      await expect(service.beginTrial('f'.repeat(64))).rejects.toThrow(/invalid-transition/)
    })

    it('refuses to confirm without an open trial', async () => {
      const service = createService()
      await expect(service.confirmTrial('f'.repeat(64))).rejects.toThrow(/invalid-transition/)
    })

    it('does not re-offer a release that already failed', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      await service.beginTrial(releaseId)
      await service.reportFailure(releaseId, 'load-error', 'boom')
      await expect(service.installFromFile(await writeEnvelope('1.0.0'))).rejects.toThrow(
        /invalid-transition/
      )
    })

    it('prunes releases that no state slot keeps', async () => {
      const service = createService()
      const first = await install(service, '1.0.0')
      const second = await install(service, '1.1.0')
      await service.getStatus()
      expect(await readdir(join(root, 'releases'))).toEqual([second])
      expect(first).not.toBe(second)
    })
  })

  describe('unpackaged-only operations', () => {
    it('refuses installFromFile and setAvatarOverride when packaged', async () => {
      const service = createService({ isPackaged: true })
      await expect(service.installFromFile(await writeEnvelope('1.0.0'))).rejects.toThrow(
        /not-available/
      )
      await expect(service.setAvatarOverride(null)).rejects.toThrow(/not-available/)
    })

    it('sets and clears the Avatar override for an installed release', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      const set = await service.setAvatarOverride(releaseId)
      expect(set.avatarOverride).toMatchObject({ releaseId, version: '1.0.0' })
      expect(set.effective).toBeNull()
      const cleared = await service.setAvatarOverride(null)
      expect(cleared.avatarOverride).toBeNull()
    })

    it('refuses an Avatar override for a release that is not installed', async () => {
      const service = createService()
      await expect(service.setAvatarOverride('f'.repeat(64))).rejects.toThrow(/missing-files/)
    })
  })

  describe('failures', () => {
    it('fails an open trial and falls back to the previous active release', async () => {
      const service = createService()
      const first = await activate(service, '1.0.0')
      const second = await install(service, '1.1.0')
      await service.beginTrial(second)
      const status = await service.reportFailure(second, 'load-error', 'import failed')
      expect(status.trial).toBeNull()
      expect(status.effective?.releaseId).toBe(first)
      expect(status.lastFailure).toMatchObject({
        reason: 'load-error',
        release: { releaseId: second }
      })
      expect(breadcrumbs).toEqual([
        ['chat_release_trial_failed', { releaseId: second, version: '1.1.0', reason: 'load-error' }]
      ])
    })

    it('fails the active release when the id is not the trial', async () => {
      const service = createService()
      const active = await activate(service, '1.0.0')
      const status = await service.reportFailure(active, 'render-error', 'crashed')
      expect(status.effective).toBeNull()
      expect(status.lastFailure?.reason).toBe('render-error')
    })

    it('rejects a candidate without opening a trial', async () => {
      const service = createService()
      const candidate = await install(service, '1.0.0')
      const status = await service.reportFailure(candidate, 'incompatible-host', 'missing react#x')
      expect(status.candidate).toBeNull()
      expect(status.trial).toBeNull()
      expect(status.effective).toBeNull()
      expect(status.lastFailure).toMatchObject({
        reason: 'incompatible-host',
        release: { releaseId: candidate }
      })
      await expect(service.installFromFile(await writeEnvelope('1.0.0'))).rejects.toThrow(
        /invalid-transition/
      )
    })

    it('leaves the status unchanged for an unknown release id', async () => {
      const service = createService()
      const active = await activate(service, '1.0.0')
      const status = await service.reportFailure('f'.repeat(64), 'render-error', 'x')
      expect(status.effective?.releaseId).toBe(active)
      expect(status.lastFailure).toBeNull()
    })

    it('fails the effective release and reloads on recoverWindow', async () => {
      const service = createService()
      await activate(service, '1.0.0')
      await service.recoverWindow()
      const status = await service.getStatus()
      expect(status.effective).toBeNull()
      expect(status.lastFailure?.reason).toBe('render-error')
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('fails the open trial rather than the active release on recoverWindow', async () => {
      const service = createService()
      const active = await activate(service, '1.0.0')
      const candidate = await install(service, '1.1.0')
      await service.beginTrial(candidate)
      await service.recoverWindow()
      const status = await service.getStatus()
      expect(status.effective?.releaseId).toBe(active)
      expect(status.lastFailure?.release.releaseId).toBe(candidate)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads onto the healthy previous release without failing it after the slot reported the failure', async () => {
      const service = createService()
      const previous = await activate(service, '1.0.0')
      const broken = await activate(service, '1.1.0')
      await service.reportFailure(broken, 'render-error', 'slot crashed')
      await service.recoverWindow()
      const status = await service.getStatus()
      expect(status.effective?.releaseId).toBe(previous)
      expect(status.lastFailure?.release.releaseId).toBe(broken)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('fails a release activated after an earlier failure when it breaks', async () => {
      const service = createService()
      await activate(service, '1.0.0')
      const broken = await activate(service, '1.1.0')
      await service.reportFailure(broken, 'render-error', 'slot crashed')
      const next = await activate(service, '1.2.0')
      await service.recoverWindow()
      const status = await service.getStatus()
      expect(status.lastFailure?.release.releaseId).toBe(next)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads on recoverWindow even when the bundled release is the one failing', async () => {
      const service = createService()
      await service.recoverWindow()
      expect(reload).toHaveBeenCalledTimes(1)
    })
  })

  describe('window recovery', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    it('fails the trial and reloads when it is not confirmed within 60 seconds', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      await service.beginTrial(releaseId)
      vi.advanceTimersByTime(59_999)
      expect((await service.getStatus()).trial).not.toBeNull()
      vi.advanceTimersByTime(1)
      const status = await service.getStatus()
      expect(status.trial).toBeNull()
      expect(status.effective).toBeNull()
      expect(status.lastFailure?.reason).toBe('confirm-timeout')
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('does not time out a confirmed trial', async () => {
      const service = createService()
      await activate(service, '1.0.0')
      vi.advanceTimersByTime(120_000)
      const status = await service.getStatus()
      expect(status.lastFailure).toBeNull()
      expect(reload).not.toHaveBeenCalled()
    })

    it('fails an open trial when the renderer dies without issuing a second reload', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      await service.beginTrial(releaseId)
      await service.onRendererGone()
      const status = await service.getStatus()
      expect(status.trial).toBeNull()
      expect(status.lastFailure?.reason).toBe('renderer-gone')
      expect(reload).not.toHaveBeenCalled()
    })

    it('ignores a dead renderer when no trial is open', async () => {
      const service = createService()
      await activate(service, '1.0.0')
      await service.onRendererGone()
      expect((await service.getStatus()).lastFailure).toBeNull()
    })

    it('fails an open trial and reloads after 10 seconds unresponsive', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      await service.beginTrial(releaseId)
      service.onRendererUnresponsive()
      vi.advanceTimersByTime(10_000)
      const status = await service.getStatus()
      expect(status.lastFailure?.reason).toBe('unresponsive')
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('keeps the trial when the renderer recovers within 10 seconds', async () => {
      const service = createService()
      const releaseId = await install(service, '1.0.0')
      await service.beginTrial(releaseId)
      service.onRendererUnresponsive()
      vi.advanceTimersByTime(9_000)
      service.onRendererResponsive()
      vi.advanceTimersByTime(30_000)
      expect((await service.getStatus()).trial).toMatchObject({ releaseId })
      expect(reload).not.toHaveBeenCalled()
    })

    it('does not reload for a hang while no trial is open', async () => {
      const service = createService()
      service.onRendererUnresponsive()
      vi.advanceTimersByTime(10_000)
      await service.getStatus()
      expect(reload).not.toHaveBeenCalled()
    })
  })

  describe('rollback', () => {
    it('rolls back to the bundled release when nothing earlier was confirmed', async () => {
      const service = createService()
      const active = await activate(service, '1.0.0')
      const status = await service.rollBack()
      expect(status.effective).toBeNull()
      expect(status.previous?.releaseId).toBe(active)
    })

    it('trials the previous release instead of switching to it directly', async () => {
      const service = createService()
      const first = await activate(service, '1.0.0')
      const second = await activate(service, '1.1.0')
      const status = await service.rollBack()
      expect(status.trial?.releaseId).toBe(first)
      expect(status.effective?.releaseId).toBe(first)
      const confirmed = await service.confirmTrial(first)
      expect(confirmed.effective?.releaseId).toBe(first)
      expect(confirmed.previous?.releaseId).toBe(second)
    })

    it('offers the bundled release when the previous release files are gone at startup', async () => {
      const first = createService()
      const older = await activate(first, '1.0.0')
      const active = await activate(first, '1.1.0')
      await rm(join(root, 'releases', older), { recursive: true, force: true })
      const restarted = createService()
      const status = await restarted.getStatus()
      expect(status.effective?.releaseId).toBe(active)
      expect(status.previous).toBeNull()
      expect(status.rollbackTarget).toBe('bundled')
      expect((await persistedState()).previous).toBeNull()
      expect((await restarted.rollBack()).effective).toBeNull()
    })

    it('logs the release involved in every rollback', async () => {
      const events: [string, Record<string, string | number>][] = []
      const service = createService({ log: (event, data) => events.push([event, data]) })
      const first = await activate(service, '1.0.0')
      const second = await activate(service, '1.1.0')
      await service.rollBack()
      await service.confirmTrial(first)
      await service.rollBack()
      await service.confirmTrial(second)
      const rollbacks = events.filter(([event]) => event === 'rollback')
      expect(rollbacks).toEqual([
        ['rollback', { releaseId: first, version: '1.0.0', target: 'previous' }],
        ['rollback', { releaseId: second, version: '1.1.0', target: 'previous' }]
      ])
    })

    it('logs the active release when rolling back to bundled', async () => {
      const events: [string, Record<string, string | number>][] = []
      const service = createService({ log: (event, data) => events.push([event, data]) })
      const active = await activate(service, '1.0.0')
      await service.rollBack()
      expect(events.filter(([event]) => event === 'rollback')).toEqual([
        ['rollback', { releaseId: active, version: '1.0.0', target: 'bundled' }]
      ])
    })

    it('refuses when there is nothing to roll back', async () => {
      await expect(createService().rollBack()).rejects.toThrow(/invalid-transition/)
    })
  })

  describe('persistence and startup recovery', () => {
    it('fails an interrupted trial at the next start', async () => {
      const first = createService()
      const active = await activate(first, '1.0.0')
      const candidate = await install(first, '1.1.0')
      await first.beginTrial(candidate)
      const second = createService()
      const status = await second.getStatus()
      expect(status.trial).toBeNull()
      expect(status.effective?.releaseId).toBe(active)
      expect(status.lastFailure?.reason).toBe('interrupted')
    })

    it('fails an active release whose files were altered', async () => {
      const first = createService()
      const active = await activate(first, '1.0.0')
      await writeFile(join(root, 'releases', active, 'chat.mjs'), 'tampered')
      const status = await createService().getStatus()
      expect(status.effective).toBeNull()
      expect(status.lastFailure?.reason).toBe('missing-files')
    })

    it('loads a corrupt state file as the empty state and keeps the bad file aside', async () => {
      await mkdir(root, { recursive: true })
      await writeFile(join(root, 'state.json'), '{not json')
      const status = await createService().getStatus()
      expect(status.effective).toBeNull()
      expect((await readdir(root)).some((name) => name.startsWith('state.json.corrupt-'))).toBe(
        true
      )
    })

    it('reports the bundled release in recovery mode without changing the state file', async () => {
      const first = createService()
      const active = await activate(first, '1.0.0')
      const before = await readFile(join(root, 'state.json'), 'utf8')
      const recovering = createService({
        env: {
          QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: signer.publicPem,
          QUIRKY_PLUGIN_RECOVERY: '1'
        }
      })
      const status = await recovering.getStatus()
      expect(status.recoveryMode).toBe(true)
      expect(status.effective).toBeNull()
      expect(await recovering.rollBack()).toMatchObject({ recoveryMode: true })
      expect(await readFile(join(root, 'state.json'), 'utf8')).toBe(before)
      expect((await persistedState()).active).toMatchObject({ releaseId: active })
    })
  })

  describe('update check', () => {
    it('returns the status unchanged when no feed is configured', async () => {
      const service = createService()
      const before = await service.getStatus()
      expect(await service.checkForUpdate()).toEqual(before)
    })

    it('offers the latest release from a file feed as the candidate', async () => {
      const envelopePath = await writeEnvelope('2.0.0')
      const feedPath = join(dir, 'feed.json')
      await writeFile(
        feedPath,
        JSON.stringify({
          latest: { version: '2.0.0', url: pathToFileURL(envelopePath).href }
        })
      )
      const service = createService({
        env: {
          QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: signer.publicPem,
          QUIRKY_CHAT_RELEASE_FEED_URL: pathToFileURL(feedPath).href
        }
      })
      const status = await service.checkForUpdate()
      expect(status).toMatchObject({
        updateSource: 'configured',
        checking: false,
        updateError: null,
        candidate: { version: '2.0.0' }
      })
    })

    it('reports an update error when the release is not trusted', async () => {
      const envelopePath = await writeEnvelope('2.0.0')
      const feedPath = join(dir, 'feed.json')
      await writeFile(
        feedPath,
        JSON.stringify({ latest: { version: '2.0.0', url: pathToFileURL(envelopePath).href } })
      )
      const service = createService({
        env: { QUIRKY_CHAT_RELEASE_FEED_URL: pathToFileURL(feedPath).href }
      })
      const status = await service.checkForUpdate()
      expect(status.candidate).toBeNull()
      expect(status.updateError).toMatch(/untrusted-signature/)
    })

    it('does not download a release whose version is already active', async () => {
      const service = createService()
      await activate(service, '1.0.0')
      const feedPath = join(dir, 'feed.json')
      await writeFile(
        feedPath,
        JSON.stringify({ latest: { version: '1.0.0', url: 'file:///does/not/exist.qcr' } })
      )
      const checking = createService({
        env: {
          QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: signer.publicPem,
          QUIRKY_CHAT_RELEASE_FEED_URL: pathToFileURL(feedPath).href
        }
      })
      expect((await checking.checkForUpdate()).updateError).toBeNull()
    })

    it('refuses an https feed that points at a local file', async () => {
      const fetchRemote = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ latest: { version: '2.0.0', url: 'file:///tmp/chat.qcr' } })
          )
      )
      const service = createService({
        env: {
          QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: signer.publicPem,
          QUIRKY_CHAT_RELEASE_FEED_URL: 'https://example.test/feed.json'
        },
        fetchRemote
      })
      const status = await service.checkForUpdate()
      expect(fetchRemote).toHaveBeenCalledTimes(1)
      expect(status.updateError).toMatch(/update-failed/)
    })
  })

  it('pushes the new status to listeners after a change', async () => {
    const service = createService()
    const seen: (string | undefined)[] = []
    service.onChanged((status) => seen.push(status.candidate?.version))
    await install(service, '1.0.0')
    await service.getStatus()
    expect(seen).toContain('1.0.0')
  })
})
