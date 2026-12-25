// Isolated Avatar and Bot profiles on a real Mercury owner, the real supervisor, owner process,
// profile service and Messages relay, and a loopback Anthropic stand-in in place of
// api.anthropic.com. It runs on one of two builds. The signed lane (MERCURY_SIGNED_LANE=1) installs
// the release this build pins through the product installer and launches it only after the
// product's own signature, notarization and digest check. Otherwise it runs on the combined
// unsigned build, which tests/tools/mercury-real-owner/fetch-qualified-gateway.sh checks by digest
// against the pin CI names in MERCURY_REAL_GATEWAY_PIN, and skips where no job sets
// MERCURY_REAL_GATEWAY. No live or paid provider is ever called.

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MERCURY_API_CONSENT_REVISION } from '../../shared/mercury-profiles'
import type { SecretStore } from '../../shared/secret-store'
import Database from '../sqlite/sync-database'
import {
  FAKE_ANTHROPIC_FLAKY,
  FAKE_ANTHROPIC_KEYS,
  FakeAnthropicMessages
} from './__fixtures__/fake-anthropic-messages'
import { PIN, testManifest } from './__fixtures__/mercury-real-gateway-inputs'
import {
  installSignedMercury,
  SIGNED_EXPECTATIONS,
  type SignedExpectations
} from './__fixtures__/mercury-signed-install'
import { emptyMercuryPolicyGrant } from './mercury-execution-policy'
import { MercuryMessagesRelay, type MercuryProviderRoute } from './mercury-messages-relay'
import { MercuryMigrationCoordinator } from './mercury-migration-coordinator'
import { MercuryMigrationJournal } from './mercury-migration-journal'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import { MercuryOwnerProcess } from './mercury-owner-process'
import { mercuryProfileKey, mercuryProfilePaths } from './mercury-profile-store'
import { MercuryProfileRegistry, type MercuryProfileSlot } from './mercury-profile-registry'
import { MercuryProfileRefusedError, MercuryProfileService } from './mercury-profile-service'
import { MercuryProviderCredentials } from './mercury-provider-credentials'
import type { MercuryRuntimeFeatures } from './mercury-runtime-capabilities'
import { verifyMercuryRelease } from './mercury-managed-runtime'
import { MercuryRuntimeManager, type MercuryRuntimeManagerDeps } from './mercury-runtime-manager'
import { missingMercuryRefusals, type MercuryManifest } from './mercury-runtime-release'
import { MercurySessionService } from './mercury-session-service'
import { countUnsettledAdmissions } from './mercury-session-store'
import { LedgerSpendGate } from './mercury-spend-gate'
import { MercurySpendLedger } from './mercury-spend-ledger'
import type { MercurySubmissionSpend } from './mercury-spend-turn'

const BINARY = process.env.MERCURY_REAL_GATEWAY ?? ''
/** Set only by mercury-signed-qualification.yml: the suite must then run on the signed release the
 *  product installer verified, and fails rather than skip or fall back to a pin file. */
const SIGNED_LANE = process.env.MERCURY_SIGNED_LANE === '1'
/** What the owner must prove: Quirky's own requirements of a signed build, or the pin's. */
const EXPECT: SignedExpectations = SIGNED_LANE ? SIGNED_EXPECTATIONS : PIN.expect
/** Only an owner that negotiates spend grants runs the cases that need one. */
const METERED = EXPECT.runtimeCapabilities.includes('quirky-spend-grant-v1')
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
  clone: keyFor('clone'),
  spendRetry: keyFor('spend-retry'),
  spendRefuse: keyFor('spend-refuse'),
  spendGrantless: keyFor('spend-grantless'),
  migrate: keyFor('migrate'),
  consent: keyFor('consent'),
  rotateOld: keyFor('rotate-old'),
  rotateNew: keyFor('rotate-new'),
  rotateSibling: keyFor('rotate-sibling')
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
  // an owner's atomic write can rename its temp file away between listing and reading; list again
  for (let attempt = 0; ; attempt += 1) {
    const entries = await readdir(dir, { withFileTypes: true, recursive: true })
    const files = entries.filter(
      (entry) => entry.isFile() && !entry.parentPath.includes('/release')
    )
    const read = await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name)
        const text = await readFile(path).then(
          (bytes) => bytes.toString('latin1'),
          (error: unknown) => {
            if (
              attempt < 20 &&
              error instanceof Error &&
              'code' in error &&
              error.code === 'ENOENT'
            ) {
              return null
            }
            throw error
          }
        )
        return text === null ? null : { path, text }
      })
    )
    if (read.every((file) => file !== null)) {
      return read.filter((file) => file !== null)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

describe.skipIf(!SIGNED_LANE && (BINARY === '' || process.platform !== 'darwin'))(
  `isolated Mercury profiles on the real ${SIGNED_LANE ? 'signed' : PIN.generation} gateway`,
  () => {
    const upstream = new FakeAnthropicMessages()
    const owners: MercuryOwnerProcess[] = []
    const tokens: string[] = []
    /** The route each profile's owner runs on now, as the relay issued it. */
    const routes = new Map<string, MercuryProviderRoute>()
    const runtimes: MercuryRuntimeFeatures[] = []
    const diagnostics: string[] = []
    const souls = new Map([
      ['bot-1', '# Helper\n\nReview pull requests.\n'],
      ['bot-2', '# Helper\n\nTriage issues.\n'],
      ['bot-1-copy', '# Helper\n\nReview pull requests.\n'],
      ['bot-rate', '# Helper\n\nWait.\n'],
      ['bot-credit', '# Helper\n\nWait.\n'],
      ['bot-idle', '# Helper\n\nWait.\n'],
      ['bot-spend-retry', '# Helper\n\nWatch the spending.\n'],
      ['bot-spend-refuse', '# Helper\n\nWatch the spending.\n'],
      ['bot-spend-grantless', '# Helper\n\nWatch the spending.\n'],
      ['bot-migrate', '# Helper\n\nMove with me.\n'],
      ['bot-consent', '# Helper\n\nWait for consent.\n'],
      ['bot-rotate', '# Helper\n\nKeep going.\n'],
      ['bot-rotate-sibling', '# Helper\n\nKeep going.\n']
    ])
    let root = ''
    let mercuryRoot = ''
    let workspace = ''
    let manager: MercuryRuntimeManager
    let sessions: MercurySessionService
    let relay: MercuryMessagesRelay
    let service: MercuryProfileService
    let ledger: MercurySpendLedger
    let registry: MercuryProfileRegistry
    let pinned: MercuryManifest
    let releaseTag = ''

    beforeAll(async () => {
      for (const method of ['warn', 'error', 'info', 'log'] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          diagnostics.push(args.map(String).join(' '))
        })
      }
      // a short root keeps each owner's control socket path bindable
      root = await mkdtemp('/private/tmp/mqp-')
      mercuryRoot = join(root, 'mercury')
      workspace = join(root, 'workspace')
      await mkdir(workspace)
      let release: Pick<
        MercuryRuntimeManagerDeps,
        'host' | 'pinnedManifest' | 'installedRelease' | 'releaseFolder' | 'verifyLaunch'
      >
      if (SIGNED_LANE) {
        // the binary under the scan-skipped release folder, put there by the product installer
        const install = await installSignedMercury(
          join(root, 'release'),
          AbortSignal.timeout(10 * 60_000)
        )
        pinned = install.manifest
        releaseTag = install.tag
        release = {
          ...install.source,
          verifyLaunch: (folder, manifest, signal) =>
            verifyMercuryRelease(folder, manifest, 'launch', signal)
        }
      } else {
        expect(await sha256(BINARY)).toBe(PIN.binary.sha256)
        pinned = await testManifest(BINARY)
        releaseTag = `mercury-v${pinned.version}`
        const folder = join(root, 'release', pinned.version)
        await mkdir(folder, { recursive: true })
        await symlink(BINARY, join(folder, pinned.binary.path))
        release = {
          host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
          pinnedManifest: () => pinned,
          installedRelease: () => ({ folder, version: pinned.version, current: true }),
          releaseFolder: () => folder,
          // the unsigned build is held to its digest; signature checks need the signed lane
          verifyLaunch: async (launchFolder, expected) => {
            if (
              (await sha256(join(launchFolder, expected.binary.path))) !== expected.binary.sha256
            ) {
              throw new Error('the pinned Mercury test build changed')
            }
          }
        }
      }
      // only a build that refuses all nine capabilities may reach the manager
      expect(missingMercuryRefusals(pinned.unsupportedCapabilities)).toEqual(EXPECT.missingRefusals)
      expect(EXPECT.missingRefusals).toEqual([])
      expect(EXPECT.managerLifecycle).toBe(true)
      await upstream.listen()
      registry = new MercuryProfileRegistry(mercuryRoot)
      const credentials = new MercuryProviderCredentials(mercuryRoot, () => sealing)
      // on disk under the scanned root, so no grant or key it holds escapes the secret scan
      ledger = new MercurySpendLedger({ directory: join(root, 'spend-ledger') })
      ledger.heartbeat()
      const spend = new LedgerSpendGate(ledger)
      relay = new MercuryMessagesRelay({
        openCredential: (ref) => credentials.open(ref),
        spend,
        onProviderFault: (profileKey, fault) => service.onProviderFault(profileKey, fault),
        upstream: { url: upstream.url }
      })
      manager = new MercuryRuntimeManager({
        mercuryRoot,
        ...release,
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
            routes.set(grant.profileKey, route)
            return route
          },
          revokeProfile: (profileKey) => relay.revokeProfile(profileKey),
          revokeCredential: (credentialRef) => relay.revokeCredential(credentialRef)
        },
        ledger,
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
    }, 15 * 60_000)

    afterAll(async () => {
      await sessions?.shutdown()
      await manager?.shutdown()
      await relay?.close()
      ledger?.release()
      await upstream.close()
      vi.restoreAllMocks()
      if (root) {
        await rm(root, { recursive: true, force: true })
      }
    }, 60_000)

    async function ready(slot: MercuryProfileSlot, apiKey: string): Promise<void> {
      service.setEngine(slot, 'mercury')
      await service.setCredential(slot, apiKey)
      await service.setConsent(slot, MERCURY_API_CONSENT_REVISION, true)
    }

    async function chatOf(slot: MercuryProfileSlot, chatKey: string) {
      const client = await sessions.client(service.ref(slot), emptyMercuryPolicyGrant(slot.role))
      return client.chat(chatKey, { title: chatKey, cwd: workspace })
    }

    /** One turn you sent: its grant is open only while it runs. */
    function ownerTurn(slot: MercuryProfileSlot, chatKey: string, text: string) {
      return runTurn(slot, chatKey, text, service.openOwnerTurn(slot, `${chatKey}:${text}`))
    }

    /** One turn nobody sent, which may spend only inside its profile's limits. */
    function unattendedTurn(slot: MercuryProfileSlot, chatKey: string, text: string) {
      const budget = { assignmentId: null, capMicros: null, parentGrantHash: null }
      return runTurn(
        slot,
        chatKey,
        text,
        service.openUnattendedTurn(slot, `${chatKey}:${text}`, budget)
      )
    }

    async function runTurn(
      slot: MercuryProfileSlot,
      chatKey: string,
      text: string,
      spend: MercurySubmissionSpend
    ) {
      try {
        const chat = await chatOf(slot, chatKey)
        const before = chat.admissions().length
        await chat.submit(text, { spend })
        await until(
          () =>
            chat.admissions().length > before &&
            ['terminal', 'unknown'].includes(chat.admissions().at(-1)?.state ?? ''),
          `the turn "${text}"`
        )
        return chat
      } finally {
        spend.close()
      }
    }

    /** Every attempt the relay reserved for one profile, in the order it reserved them. */
    function attempts(profileKey: string) {
      const db = new Database(join(root, 'spend-ledger', 'spend', 'spend.db'), { readonly: true })
      try {
        return db
          .prepare(
            'SELECT call_id, attempt_id, call_kind, state, reserved_micros FROM spend_attempts ' +
              'WHERE profile_key = ? ORDER BY created_ms, rowid'
          )
          .all(profileKey)
          .map((row) => ({
            callId: String(row.call_id),
            attemptId: String(row.attempt_id),
            kind: String(row.call_kind),
            state: String(row.state),
            reservedMicros: Number(row.reserved_micros)
          }))
      } finally {
        db.close()
      }
    }

    function today(profileKey: string) {
      const day = ledger.totals(profileKey).find((totals) => totals.period === 'day')
      if (!day) {
        throw new Error('the ledger kept no day for this profile')
      }
      return day
    }

    it('streams an owner turn through the relay on the profile key, which the owner never holds', async () => {
      await ready(avatar, KEYS.avatar)
      const chat = await ownerTurn(avatar, 'avatar-home', 'Say hello.')

      const [request] = upstream.forKey(KEYS.avatar)
      // a refused call names its reason in the turn's outcome and rows, which this shows on failure
      expect(
        request,
        JSON.stringify({ admission: chat.admissions().at(-1), rows: chat.rows().slice(-4) })
      ).toMatchObject({ model: 'claude-sonnet-5-5', stream: true })
      expect(chat.admissions().at(-1)?.state).toBe('terminal')
      // the profile's session ran over the capabilities the owner's readiness proof negotiated
      expect(runtimes[0]?.capabilities).toEqual(EXPECT.runtimeCapabilities)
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

    /** A bot that ran one turn you sent on the metering owner and opted in to unattended work. */
    async function meteredBot(botId: string, apiKey: string) {
      const slot = bot(botId)
      await ready(slot, apiKey)
      const { profileKey } = service.status(slot)
      const hello = await accounted(apiKey, profileKey, () => ownerTurn(slot, 'home', 'Say hello.'))
      expect(hello.sent.length, JSON.stringify(hello.made)).toBe(hello.made.length)
      expect(hello.made.every((attempt) => attempt.state === 'settled')).toBe(true)
      expect(service.spending.summary([slot]).profiles[0].mode).toBe('hard')
      service.spending.setControls(slot, ledger.controls(profileKey).revision, { unattended: true })
      return { slot, profileKey, hello }
    }

    /** Everything one action sent upstream on `apiKey` and reserved for the profile, nothing filtered. */
    async function accounted<T>(apiKey: string, profileKey: string, action: () => Promise<T>) {
      const sentBefore = upstream.forKey(apiKey).length
      const madeBefore = attempts(profileKey).length
      const result = await action()
      // a call sent after the turn ended would still be counted here
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      return {
        result,
        sent: upstream.forKey(apiKey).slice(sentBefore),
        made: attempts(profileKey).slice(madeBefore)
      }
    }

    it.runIf(METERED)(
      'metered: sends an overloaded call again as a new attempt and keeps the first one uncertain',
      async () => {
        const { slot, profileKey, hello } = await meteredBot('bot-spend-retry', KEYS.spendRetry)
        service.spending.setLimit(slot, 'day', 5_000_000, null)
        expect(service.spending.unattendedReady(slot)).toBe(true)
        const text = `${FAKE_ANTHROPIC_FLAKY} Check the queue.`

        const {
          result: chat,
          sent,
          made
        } = await accounted(KEYS.spendRetry, profileKey, () => unattendedTurn(slot, 'queue', text))

        const detail = JSON.stringify({ admission: chat.admissions().at(-1), made })
        expect(chat.admissions().at(-1)?.outcome, detail).toBe(
          hello.result.admissions().at(-1)?.outcome
        )
        // every request upstream is one reserved attempt: the overloaded one and its single retry
        expect(sent.length, detail).toBe(2)
        expect(made.length, detail).toBe(2)
        expect(sent.every((request) => request.text.includes(text))).toBe(true)
        expect(new Set(made.map((attempt) => attempt.callId)).size, detail).toBe(1)
        expect(
          made.map((attempt) => attempt.state),
          detail
        ).toEqual(['uncertain', 'settled'])
        expect(new Set(made.map((attempt) => attempt.attemptId)).size).toBe(2)
        expect(made.some((attempt) => attempt.attemptId === attempt.callId)).toBe(false)
        const day = today(profileKey)
        expect(day.uncertainCalls).toBe(1)
        expect(day.uncertainMicros).toBe(made[0]?.reservedMicros)
        expect(day.projectedMicros).toBe(day.settledMicros + day.uncertainMicros)
      },
      300_000
    )

    it.runIf(METERED)(
      'metered: refuses a retry the limit has no room for before it reaches the provider',
      async () => {
        const { slot, profileKey, hello } = await meteredBot('bot-spend-refuse', KEYS.spendRefuse)
        const bound = hello.made[0]?.reservedMicros ?? 0
        expect(bound).toBeGreaterThan(0)
        // room for one more bound the size of the hello turn's, not two
        const limit = today(profileKey).projectedMicros + Math.floor(bound * 1.5)
        service.spending.setLimit(slot, 'day', limit, null)
        expect(service.spending.unattendedReady(slot)).toBe(true)
        const text = `${FAKE_ANTHROPIC_FLAKY} Check again.`

        const {
          result: chat,
          sent,
          made
        } = await accounted(KEYS.spendRefuse, profileKey, () => unattendedTurn(slot, 'again', text))

        const detail = JSON.stringify({ admission: chat.admissions().at(-1), made, limit })
        expect(sent, detail).toHaveLength(1)
        expect(sent[0]?.text).toContain(text)
        expect(
          made.map((attempt) => attempt.state),
          detail
        ).toEqual(['uncertain'])
        expect(chat.admissions().at(-1)?.state, detail).toBe('terminal')
        expect(chat.admissions().at(-1)?.outcome, detail).not.toBe(
          hello.result.admissions().at(-1)?.outcome
        )
        // the refused retry released nothing: the first attempt's whole bound still counts
        const day = today(profileKey)
        expect(day.uncertainCalls).toBe(1)
        expect(day.uncertainMicros).toBe(made[0]?.reservedMicros)
        expect(day.projectedMicros).toBe(day.settledMicros + day.uncertainMicros)
        expect(day.projectedMicros).toBeLessThanOrEqual(limit)
      },
      300_000
    )

    it.runIf(METERED)(
      'metered: refuses a call or a turn without a grant before anything reaches the provider',
      async () => {
        const { slot, profileKey } = await meteredBot('bot-spend-grantless', KEYS.spendGrantless)
        const route = routes.get(profileKey)
        if (!route) {
          throw new Error('the relay issued no route for this profile')
        }

        const { result, sent, made } = await accounted(
          KEYS.spendGrantless,
          profileKey,
          async () => {
            // what an owner that ignores the spend relay would send: the route's own token, no grant
            const direct = await fetch(route.baseUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-api-key': route.token },
              body: JSON.stringify({
                model: 'claude-sonnet-5-5',
                max_tokens: 64,
                messages: [{ role: 'user', content: 'Spend without a grant.' }]
              })
            })
            // a turn submitted to the metering owner with no spend of its own
            const chat = await chatOf(slot, 'grantless')
            const submitted = await chat.submit('Run without a grant.')
            return { status: direct.status, refusal: await direct.json(), submitted }
          }
        )

        expect(result.status).toBe(403)
        expect(result.refusal).toMatchObject({ error: { quirky_spend_refusal: 'grant-missing' } })
        expect(result.submitted).toMatchObject({
          state: 'rejected',
          reason: 'spend_refused:grant-missing'
        })
        expect(sent).toHaveLength(0)
        expect(made).toHaveLength(0)
      },
      300_000
    )

    it('rotates the key of a profile in use: its old route loses access and a sibling keeps its own', async () => {
      const rotating = bot('bot-rotate')
      const sibling = bot('bot-rotate-sibling')
      await ready(rotating, KEYS.rotateOld)
      await ready(sibling, KEYS.rotateSibling)
      await ownerTurn(rotating, 'home', 'Remember FACT-ROTATE-5.')
      await ownerTurn(sibling, 'home', 'Remember FACT-SIBLING-2.')
      const rotatingKey = service.status(rotating).profileKey
      const siblingKey = service.status(sibling).profileKey
      const oldRoute = routes.get(rotatingKey)
      const siblingRoute = routes.get(siblingKey)
      if (!oldRoute || !siblingRoute) {
        throw new Error('the relay issued no route for a profile in use')
      }
      const oldFingerprint = service.status(rotating).credential.fingerprint
      const sentOnOldKey = upstream.forKey(KEYS.rotateOld).length

      await service.setCredential(rotating, KEYS.rotateNew)

      // what the old owner would send next: its route is revoked, so the relay never reaches upstream
      const probe = (route: MercuryProviderRoute) =>
        fetch(route.baseUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': route.token },
          body: JSON.stringify({
            model: 'claude-sonnet-5-5',
            max_tokens: 16,
            messages: [{ role: 'user', content: 'Use this route.' }]
          })
        })
      const sent = upstream.requests.length
      expect((await probe(oldRoute)).status).toBe(401)
      // the sibling's route still authenticates; only the missing grant refuses it
      expect((await probe(siblingRoute)).status).not.toBe(401)
      expect(upstream.requests.length).toBe(sent)

      // the next turn runs on a new route with the new key and keeps the conversation
      await ownerTurn(rotating, 'home', 'What did I ask you to remember?')
      expect(routes.get(rotatingKey)?.token).not.toBe(oldRoute.token)
      expect(upstream.forKey(KEYS.rotateOld)).toHaveLength(sentOnOldKey)
      expect(upstream.forKey(KEYS.rotateNew).at(-1)?.text).toContain('FACT-ROTATE-5')
      expect(service.status(rotating).credential.fingerprint).not.toBe(oldFingerprint)

      // the sibling keeps its own store, key and route, and never sees the rotated profile's work
      await ownerTurn(sibling, 'home', 'What did I ask you to remember?')
      expect(routes.get(siblingKey)?.token).toBe(siblingRoute.token)
      expect(upstream.forKey(KEYS.rotateSibling).at(-1)?.text).toContain('FACT-SIBLING-2')
      const saw = (apiKey: string, fact: string) =>
        upstream.forKey(apiKey).some((request) => request.text.includes(fact))
      expect(saw(KEYS.rotateSibling, 'FACT-ROTATE-5')).toBe(false)
      expect(saw(KEYS.rotateNew, 'FACT-SIBLING-2')).toBe(false)
    }, 300_000)

    it('runs the next turn of an open chat after consent is withdrawn and given back', async () => {
      const slot = bot('bot-consent')
      await ready(slot, KEYS.consent)
      const chat = await ownerTurn(slot, 'home', 'Remember FACT-CONSENT-3.')
      const sent = upstream.forKey(KEYS.consent).length

      await service.setConsent(slot, MERCURY_API_CONSENT_REVISION, false)
      await service.setConsent(slot, MERCURY_API_CONSENT_REVISION, true)

      expect(await ownerTurn(slot, 'home', 'What did I ask you to remember?')).toBe(chat)
      const after = upstream.forKey(KEYS.consent).slice(sent)
      expect(after.some((request) => request.text.includes('FACT-CONSENT-3'))).toBe(true)
    }, 300_000)

    it('migrates a ready bot, rolls it back with its owner drained, and returns to the same store', async () => {
      const migrating = bot('bot-migrate')
      await service.setCredential(migrating, KEYS.migrate)
      await service.setConsent(migrating, MERCURY_API_CONSENT_REVISION, true)
      // the release this suite runs on, approved only inside this coordinator
      const tag = releaseTag
      const migration = new MercuryMigrationCoordinator({
        journal: new MercuryMigrationJournal(join(root, 'migration')),
        registry,
        profiles: service,
        supervisors: {
          slots: () => [{ slot: migrating, label: 'Migrating bot' }],
          switchEngine: async (_slot, _engine, write) => {
            write()
            return 'switched'
          }
        },
        release: () => ({ pinnedTag: tag, installedVersion: pinned.version }),
        approval: () => ({
          releaseTag: tag,
          stage: 'default',
          decision: 'https://github.com/zpyoung/quirky/issues/1007#issuecomment-7671488604'
        }),
        capabilities: () => ['mercury-profiles.v1', 'mercury-spend.v1', 'mercury-migration.v1'],
        quirkyVersion: () => '2026.1213.0',
        installCohort: () => 'existing'
      })
      const plan = migration.status().slots
      // no limit is used up, and this build doesn't meter, so only turns you send may spend
      expect(plan).toEqual([
        expect.objectContaining({
          engine: 'claude',
          block: null,
          spendBlock: null,
          unattendedReady: false
        })
      ])

      expect((await migration.migrate(plan.map((slot) => slot.profileKey))).decision).toBe(
        'migrated'
      )
      expect(service.engine(migrating)).toBe('mercury')
      await ownerTurn(migrating, 'home', 'Remember FACT-MIGRATE-3.')
      const pid = owners.at(-1)?.pid
      const launched = owners.length

      // rollback drains the real owner, keeps its store, and records the spend it still holds
      const rolledBack = await migration.rollback(false)
      expect(rolledBack.decision).toBe('rolled-back')
      const profileKey = plan[0]?.profileKey ?? ''
      const [left] = rolledBack.lastRun?.slots ?? []
      expect(left).toEqual(
        expect.objectContaining({ from: 'mercury', to: 'claude', result: 'moved', ambiguous: 0 })
      )
      expect(left?.unresolved).toEqual(ledger.unresolved(profileKey))
      expect(left?.unresolved?.inFlightCalls).toBe(0)
      expect(service.engine(migrating)).toBe('claude')
      await until(() => !processAlive(pid), 'the drained owner')
      const store = mercuryProfilePaths(mercuryRoot, profileKey).dataDir
      expect((await readdir(store)).length).toBeGreaterThan(0)

      // coming back continues on the same store and conversation, on a new owner
      await migration.migrate(plan.map((slot) => slot.profileKey))
      await ownerTurn(migrating, 'home', 'What did I ask you to remember?')
      expect(owners.length).toBe(launched + 1)
      expect(upstream.forKey(KEYS.migrate).at(-1)?.text).toContain('FACT-MIGRATE-3')
      const journal = await readFile(join(root, 'migration', 'mercury-migration.json'), 'utf8')
      expect(journal).not.toContain(KEYS.migrate)
      expect(journal).not.toContain('Migrating bot')
    }, 600_000)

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

function processAlive(pid: number | undefined): boolean {
  if (pid === undefined) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
