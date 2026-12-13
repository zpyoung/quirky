// Isolated Avatar and Bot profiles on a real Mercury owner: the combined build with all nine
// refusals, which tests/tools/mercury-real-owner/fetch-qualified-gateway.sh checks by digest against
// the pin CI names in MERCURY_REAL_GATEWAY_PIN, the real supervisor, owner process, profile service
// and Messages relay, and a loopback Anthropic stand-in in place of api.anthropic.com. Only the
// no-secret CI job sets MERCURY_REAL_GATEWAY; elsewhere this suite skips. No live or paid provider
// is ever called, and the product never installs this build.

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MERCURY_API_CONSENT_REVISION } from '../../shared/mercury-profiles'
import type { SecretStore } from '../../shared/secret-store'
import { FAKE_ANTHROPIC_KEYS, FakeAnthropicMessages } from './__fixtures__/fake-anthropic-messages'
import { PIN, testManifest } from './__fixtures__/mercury-real-gateway-inputs'
import { emptyMercuryPolicyGrant } from './mercury-execution-policy'
import { MercuryMessagesRelay, type MercuryProviderRoute } from './mercury-messages-relay'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import { MercuryOwnerProcess } from './mercury-owner-process'
import { mercuryProfileKey, mercuryProfilePaths } from './mercury-profile-store'
import { MercuryProfileRegistry, type MercuryProfileSlot } from './mercury-profile-registry'
import { MercuryProfileRefusedError, MercuryProfileService } from './mercury-profile-service'
import { MercuryProviderCredentials } from './mercury-provider-credentials'
import type { MercuryRuntimeFeatures } from './mercury-runtime-capabilities'
import { MercuryRuntimeManager } from './mercury-runtime-manager'
import { missingMercuryRefusals } from './mercury-runtime-release'
import { MercurySessionService } from './mercury-session-service'
import { countUnsettledAdmissions } from './mercury-session-store'
import { OwnerTurnSpendGate } from './mercury-spend-gate'

const BINARY = process.env.MERCURY_REAL_GATEWAY ?? ''
const run = `${Date.now()}`
const keyFor = (name: string) =>
  `sk-ant-api03-${name}-${createHash('sha256')
    .update(name + run)
    .digest('hex')
    .slice(0, 20)}`
const KEYS = {
  avatar: keyFor('avatar'),
  bot1: keyFor('bot1'),
  bot2: keyFor('bot2'),
  clone: keyFor('clone')
}

const avatar: MercuryProfileSlot = { quirkyProfileId: 'real-gateway', role: 'avatar' }
const bot = (botId: string): MercuryProfileSlot => ({
  quirkyProfileId: 'real-gateway',
  role: 'bot',
  botId
})

// seals reversibly but never as plaintext, as the Keychain-backed store does
const sealing: SecretStore = {
  isEncryptionAvailable: () => true,
  describeProtectionGap: () => null,
  encryptString: (text) =>
    Buffer.from(Buffer.from(text).toString('base64').split('').toReversed().join('')),
  decryptString: (cipher) =>
    Buffer.from(cipher.toString().split('').toReversed().join(''), 'base64').toString()
}

/** The lease as acquired, noting the runtime its owner negotiated. */
function recordingRuntime(
  lease: MercuryOwnerLease,
  runtimes: MercuryRuntimeFeatures[]
): MercuryOwnerLease {
  runtimes.push(lease.runtime)
  return lease
}

async function sha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

async function until(check: () => boolean, what: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** Every file under `dir` as text, skipping the release folder that only links the binary. */
async function everyFile(dir: string): Promise<{ path: string; text: string }[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  const files = entries.filter((entry) => entry.isFile() && !entry.parentPath.includes('/release'))
  return Promise.all(
    files.map(async (entry) => {
      const path = join(entry.parentPath, entry.name)
      return { path, text: (await readFile(path)).toString('latin1') }
    })
  )
}

describe.skipIf(BINARY === '' || process.platform !== 'darwin')(
  `isolated Mercury profiles on the real ${PIN.generation} gateway`,
  () => {
    const upstream = new FakeAnthropicMessages()
    const owners: MercuryOwnerProcess[] = []
    const tokens: string[] = []
    const runtimes: MercuryRuntimeFeatures[] = []
    const diagnostics: string[] = []
    const souls = new Map([
      ['bot-1', '# Helper\n\nReview pull requests.\n'],
      ['bot-2', '# Helper\n\nTriage issues.\n'],
      ['bot-1-copy', '# Helper\n\nReview pull requests.\n'],
      ['bot-rate', '# Helper\n\nWait.\n'],
      ['bot-credit', '# Helper\n\nWait.\n'],
      ['bot-idle', '# Helper\n\nWait.\n']
    ])
    let root = ''
    let mercuryRoot = ''
    let workspace = ''
    let manager: MercuryRuntimeManager
    let sessions: MercurySessionService
    let relay: MercuryMessagesRelay
    let service: MercuryProfileService

    beforeAll(async () => {
      expect(await sha256(BINARY)).toBe(PIN.binary.sha256)
      const pinned = await testManifest(BINARY)
      // only a build that refuses all nine capabilities may reach the manager
      expect(missingMercuryRefusals(pinned.unsupportedCapabilities)).toEqual([])
      expect(PIN.expect.managerLifecycle).toBe(true)
      for (const method of ['warn', 'error', 'info', 'log'] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          diagnostics.push(args.map(String).join(' '))
        })
      }
      await upstream.listen()
      // a short root keeps each owner's control socket path bindable
      root = await mkdtemp('/private/tmp/mqp-')
      mercuryRoot = join(root, 'mercury')
      workspace = join(root, 'workspace')
      await mkdir(workspace)
      const release = join(root, 'release', pinned.version)
      await mkdir(release, { recursive: true })
      await symlink(BINARY, join(release, pinned.binary.path))
      const registry = new MercuryProfileRegistry(mercuryRoot)
      const credentials = new MercuryProviderCredentials(mercuryRoot, () => sealing)
      const spend = new OwnerTurnSpendGate()
      relay = new MercuryMessagesRelay({
        openCredential: (ref) => credentials.open(ref),
        spend,
        onProviderFault: (profileKey, fault) => service.onProviderFault(profileKey, fault),
        upstream: { url: upstream.url }
      })
      manager = new MercuryRuntimeManager({
        mercuryRoot,
        host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
        pinnedManifest: () => pinned,
        installedRelease: () => ({ folder: release, version: pinned.version, current: true }),
        releaseFolder: () => release,
        // protocol tests pin the unsigned build by digest; signed verification is the product's
        verifyLaunch: async (folder, expected) => {
          if ((await sha256(join(folder, expected.binary.path))) !== expected.binary.sha256) {
            throw new Error('the pinned Mercury test build changed')
          }
        },
        startOwner: async (launch) => {
          const owner = await MercuryOwnerProcess.start(launch)
          owners.push(owner)
          return owner
        },
        providerRoute: (ref) => service.providerRoute(ref),
        prepareProfile: (ref, paths) => service.prepareProfile(ref, paths),
        drainGraceMs: 3_000
      })
      sessions = new MercurySessionService({
        mercuryRoot,
        acquire: async (ref) => recordingRuntime(await manager.acquire(ref), runtimes)
      })
      service = new MercuryProfileService({
        registry,
        credentials,
        relay: {
          issue: async (grant) => {
            const route: MercuryProviderRoute = await relay.issue(grant)
            tokens.push(route.token)
            return route
          },
          revokeProfile: (profileKey) => relay.revokeProfile(profileKey),
          revokeCredential: (credentialRef) => relay.revokeCredential(credentialRef)
        },
        spend,
        runtime: () => ({ available: true }),
        retireOwner: (ref) => manager.retire(ref),
        closeSessions: (ref) => sessions.close(ref, 'profile-stopped'),
        unsettledWork: (ref) =>
          countUnsettledAdmissions(mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref)).root),
        confirmedSoul: (botId) => souls.get(botId) ?? null,
        offerSoul: async () => true,
        conversationCount: () => 0,
        dataPaths: (ref) => mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref))
      })
    }, 120_000)

    afterAll(async () => {
      await sessions?.shutdown()
      await manager?.shutdown()
      await relay?.close()
      await upstream.close()
      vi.restoreAllMocks()
      if (root) {
        await rm(root, { recursive: true, force: true })
      }
    }, 60_000)

    async function ready(slot: MercuryProfileSlot, apiKey: string): Promise<void> {
      service.setEngine(slot, 'mercury')
      await service.setCredential(slot, apiKey)
      service.setConsent(slot, MERCURY_API_CONSENT_REVISION, true)
    }

    async function chatOf(slot: MercuryProfileSlot, chatKey: string) {
      const client = await sessions.client(service.ref(slot), emptyMercuryPolicyGrant(slot.role))
      return client.chat(chatKey, { title: chatKey, cwd: workspace })
    }

    /** One turn you sent: its spend window is open only while it runs. */
    async function ownerTurn(slot: MercuryProfileSlot, chatKey: string, text: string) {
      const close = service.openOwnerTurn(slot, `${chatKey}:${text}`)
      try {
        const chat = await chatOf(slot, chatKey)
        const before = chat.admissions().length
        await chat.submit(text)
        await until(
          () =>
            chat.admissions().length > before &&
            ['terminal', 'unknown'].includes(chat.admissions().at(-1)?.state ?? ''),
          `the turn "${text}"`
        )
        return chat
      } finally {
        close()
      }
    }

    it('streams an owner turn through the relay on the profile key, which the owner never holds', async () => {
      await ready(avatar, KEYS.avatar)
      const chat = await ownerTurn(avatar, 'avatar-home', 'Say hello.')

      const [request] = upstream.forKey(KEYS.avatar)
      expect(request).toMatchObject({ model: 'claude-sonnet-5-5', stream: true })
      expect(chat.admissions().at(-1)?.state).toBe('terminal')
      // the profile's session ran over the capabilities the owner's readiness proof negotiated
      expect(runtimes[0]?.capabilities).toEqual(PIN.expect.runtimeCapabilities)
      expect(runtimes[0]?.ignored).toEqual([])
      expect(
        chat
          .rows()
          .some((row) => row.body.kind === 'message' && JSON.stringify(row.body).includes('Noted'))
      ).toBe(true)
      // the owner runs with a route token in place of a key
      const owner = owners.at(-1)
      const listed = await runProcess({
        program: 'ps',
        args: ['-wwE', '-p', String(owner?.pid), '-o', 'command=']
      })
      expect(listed.stdout).not.toContain(KEYS.avatar)
      expect(tokens.some((token) => listed.stdout.includes(token))).toBe(true)
    }, 180_000)

    it('keeps an Avatar and two same-named bots on separate stores and keys through restart, archive and clone', async () => {
      await ready(bot('bot-1'), KEYS.bot1)
      await ready(bot('bot-2'), KEYS.bot2)
      await ownerTurn(bot('bot-1'), 'home', 'Remember FACT-ALPHA-7.')
      await ownerTurn(bot('bot-2'), 'home', 'Remember FACT-BRAVO-9.')
      const keys = [avatar, bot('bot-1'), bot('bot-2')].map(
        (slot) => service.status(slot).profileKey
      )
      expect(new Set(keys).size).toBe(3)
      expect(
        upstream.forKey(KEYS.bot2).some((request) => request.text.includes('FACT-ALPHA-7'))
      ).toBe(false)
      expect(
        upstream.forKey(KEYS.bot1).some((request) => request.text.includes('FACT-BRAVO-9'))
      ).toBe(false)
      // each bot runs its own confirmed SOUL.md from its own store
      const soul1 = await readFile(
        join(mercuryProfilePaths(mercuryRoot, keys[1]).dataDir, 'SOUL.md'),
        'utf8'
      )
      expect(soul1).toBe(souls.get('bot-1'))

      // restart: the same store and conversation come back on a new owner
      const launched = owners.length
      await sessions.close(service.ref(bot('bot-1')), 'restart')
      await manager.retire(service.ref(bot('bot-1')))
      await ownerTurn(bot('bot-1'), 'home', 'What did I ask you to remember?')
      expect(owners.length).toBe(launched + 1)
      expect(service.status(bot('bot-1')).profileKey).toBe(keys[1])
      expect(upstream.forKey(KEYS.bot1).at(-1)?.text).toContain('FACT-ALPHA-7')

      // archive: no turn starts, and nothing reaches the provider
      const sent = upstream.requests.length
      await service.setArchived(bot('bot-2'), true)
      expect(() => service.openOwnerTurn(bot('bot-2'), 'archived')).toThrow(
        MercuryProfileRefusedError
      )
      expect(upstream.requests.length).toBe(sent)

      // clone: a new bot id is a fresh store with none of the original's memory or key
      expect(service.status(bot('bot-1-copy')).credential.present).toBe(false)
      await ready(bot('bot-1-copy'), KEYS.clone)
      await ownerTurn(bot('bot-1-copy'), 'home', 'What do you remember?')
      expect(service.status(bot('bot-1-copy')).profileKey).not.toBe(keys[1])
      expect(
        upstream.forKey(KEYS.clone).some((request) => request.text.includes('FACT-ALPHA-7'))
      ).toBe(false)
    }, 600_000)

    it('turns a rejected key, a rate limit and exhausted credit into provider states that stop the next turn', async () => {
      const cases: [MercuryProfileSlot, string, string][] = [
        [bot('bot-1'), FAKE_ANTHROPIC_KEYS.rejected, 'credential-rejected'],
        [bot('bot-rate'), FAKE_ANTHROPIC_KEYS.rateLimited, 'rate-limited'],
        [bot('bot-credit'), FAKE_ANTHROPIC_KEYS.noCredit, 'credit-exhausted']
      ]
      for (const [slot, apiKey, reason] of cases) {
        await ready(slot, apiKey)
        await ownerTurn(slot, 'home', 'Try once.')
        expect(service.readiness(slot)).toMatchObject({ state: 'blocked', reason })
        expect(() => service.openOwnerTurn(slot, 'next')).toThrow(MercuryProfileRefusedError)
      }
      for (const [, apiKey] of cases) {
        expect(upstream.forKey(apiKey).length).toBeGreaterThan(0)
      }
    }, 600_000)

    it('refuses a turn nobody sent before it reaches the provider', async () => {
      const idle = bot('bot-idle')
      const idleKey = keyFor('idle')
      await ready(idle, idleKey)
      const chat = await chatOf(idle, 'timer')
      await chat.submit('A timer fired.')
      await until(
        () => ['terminal', 'unknown'].includes(chat.admissions().at(-1)?.state ?? ''),
        'the refused unattended turn'
      )
      expect(upstream.forKey(idleKey)).toHaveLength(0)
    }, 180_000)

    it('leaves no API key or route token in any stored state or diagnostic', async () => {
      // stored state is read at rest: sessions detach with every record written, owners drain
      await sessions.shutdown()
      await manager.shutdown()
      await writeFile(join(root, 'diagnostics.log'), diagnostics.join('\n'))
      const secrets = [...Object.values(KEYS), ...Object.values(FAKE_ANTHROPIC_KEYS), ...tokens]
      const files = await everyFile(root)
      // the scan must reach the session records and diagnostics, and look for real route tokens
      expect(tokens.length).toBeGreaterThan(0)
      expect(files.some(({ path }) => path.endsWith('/quirky-sessions.json'))).toBe(true)
      expect(files.some(({ path }) => path.endsWith('/diagnostics.log'))).toBe(true)
      for (const { path, text } of files) {
        for (const secret of secrets) {
          expect(text.includes(secret), `${secret.slice(0, 12)}… in ${path}`).toBe(false)
        }
      }
    }, 60_000)
  }
)
