// Migration fixtures on real files: the profile registry, sealed credentials, profile service and
// migration journal all live in a temp folder, and a "restart" builds them again from that folder.
// Only the Avatar and Bot runtimes are stand-ins, so each case can hold a turn open or crash midway.

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { MercuryMigrationDiagnostics } from '../../shared/mercury-migration'
import { MERCURY_API_CONSENT_REVISION, type MercuryEngine } from '../../shared/mercury-profiles'
import type { SecretStore } from '../../shared/secret-store'
import { MercuryMessagesRelay } from './mercury-messages-relay'
import {
  MercuryMigrationCoordinator,
  MercuryMigrationRefusedError,
  MercurySupervisorBusyError,
  type MercuryMigrationSupervisors
} from './mercury-migration-coordinator'
import { MercuryMigrationJournal } from './mercury-migration-journal'
import { mercuryProfileKey, mercuryProfilePaths } from './mercury-profile-store'
import { MercuryProfileRegistry, type MercuryProfileSlot } from './mercury-profile-registry'
import { MercuryProfileRefusedError, MercuryProfileService } from './mercury-profile-service'
import { MercuryProviderCredentials } from './mercury-provider-credentials'
import type { MercuryRolloutApproval } from './mercury-rollout-approval'
import { LedgerSpendGate } from './mercury-spend-gate'
import { MercurySpendLedger } from './mercury-spend-ledger'
import type { MercuryGrantRequest } from './mercury-spend-schema'

const KEYS = {
  avatar: 'sk-ant-api03-avatar-key-0000000000000',
  'bot-1': 'sk-ant-api03-bot-one-key-111111111111',
  'bot-2': 'sk-ant-api03-bot-two-key-222222222222'
} as const
const APPROVED: MercuryRolloutApproval = {
  releaseTag: 'mercury-v0.3.0',
  stage: 'default',
  decision: 'https://github.com/zpyoung/quirky/issues/1007#issuecomment-7671488604'
}

// reversible but never the plaintext, as the OS keychain seal is
const sealing: SecretStore = {
  isEncryptionAvailable: () => true,
  describeProtectionGap: () => null,
  encryptString: (text) =>
    Buffer.from(Buffer.from(text).toString('base64').split('').toReversed().join('')),
  decryptString: (cipher) =>
    Buffer.from(cipher.toString().split('').toReversed().join(''), 'base64').toString()
}

const SHAPE = { requestBytes: 1_000, maxOutputTokens: 1_000, imageBlocks: 0 }

const roots: string[] = []
const relays: MercuryMessagesRelay[] = []
const ledgers = new Set<MercurySpendLedger>()
afterEach(async () => {
  await Promise.all(relays.splice(0).map((relay) => relay.close()))
  for (const ledger of ledgers) {
    ledger.release()
  }
  ledgers.clear()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const avatar: MercuryProfileSlot = { quirkyProfileId: 'default', role: 'avatar' }
const bot = (botId: string): MercuryProfileSlot => ({
  quirkyProfileId: 'default',
  role: 'bot',
  botId
})

/** The Avatar and Bot runtimes: Claude history they keep, turns they hold, a crash mid-switch. */
class FakeSupervisors implements MercuryMigrationSupervisors {
  readonly bots = new Map<string, string>([
    ['bot-1', 'Helper'],
    ['bot-2', 'Helper']
  ])
  readonly busy = new Set<string>()
  /** Claude conversations each supervisor keeps; a switch must never drop one. */
  readonly claudeHistory = new Map<string, string[]>([
    ['avatar', ['avatar-claude-1']],
    ['bot-1', ['bot-1-claude-1', 'bot-1-claude-2']],
    ['bot-2', ['bot-2-claude-1']]
  ])
  readonly switches: string[] = []
  crashBefore: string | null = null

  slots() {
    return [
      { slot: avatar, label: 'Avatar' },
      ...[...this.bots].map(([botId, name]) => ({ slot: bot(botId), label: name }))
    ]
  }

  async switchEngine(
    slot: MercuryProfileSlot,
    engine: MercuryEngine,
    write: () => void,
    options: { stopRunning: boolean }
  ) {
    const id = slot.role === 'bot' ? slot.botId : 'avatar'
    if (this.crashBefore === id) {
      throw new Error('the process died')
    }
    if (this.busy.has(id) && !options.stopRunning) {
      return 'busy' as const
    }
    write()
    this.busy.delete(id)
    this.switches.push(`${id}->${engine}`)
    return 'switched' as const
  }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

async function fixture(
  options: {
    root?: string
    supervisors?: FakeSupervisors
    approval?: MercuryRolloutApproval | null
    pinnedTag?: string | null
    installed?: boolean
    unsettled?: () => Promise<number>
    /** False makes the owner refuse to stop, as a hung process would. */
    ownerStops?: () => boolean
    /** An earlier install unless a case says otherwise, as every host upgrading to Mercury is. */
    installCohort?: 'fresh' | 'existing' | null
  } = {}
) {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), 'mercury-migration-')))
  if (!options.root) {
    roots.push(root)
  }
  let clock = 1_000
  const now = () => (clock += 1)
  const events: string[] = []
  const registry = new MercuryProfileRegistry(root, now)
  const credentials = new MercuryProviderCredentials(root, () => sealing, now)
  // on disk beside the registry, as the host keeps it, so a restart reads the same spend
  const ledger = new MercurySpendLedger({ directory: root })
  ledger.heartbeat()
  ledgers.add(ledger)
  const spend = new LedgerSpendGate(ledger)
  const relay = new MercuryMessagesRelay({
    openCredential: (ref) => credentials.open(ref),
    spend,
    onProviderFault: () => undefined
  })
  relays.push(relay)
  const installed = options.installed ?? true
  const supervisors = options.supervisors ?? new FakeSupervisors()
  const service = new MercuryProfileService({
    registry,
    credentials,
    relay,
    ledger,
    runtime: () =>
      installed ? { available: true } : { available: false, reason: 'not installed' },
    retireOwner: async (ref) => {
      if (options.ownerStops && !options.ownerStops()) {
        throw new Error('the owner did not exit')
      }
      events.push(`retire ${mercuryProfileKey(ref)}`)
    },
    closeSessions: async (ref) => {
      events.push(`close ${mercuryProfileKey(ref)}`)
    },
    unsettledWork: options.unsettled ?? (async () => 0),
    confirmedSoul: () => '# Helper\n',
    offerSoul: async () => true,
    conversationCount: (slot) =>
      supervisors.claudeHistory.get(slot.role === 'bot' ? slot.botId : 'avatar')?.length ?? 0,
    dataPaths: (ref) => mercuryProfilePaths(root, mercuryProfileKey(ref)),
    now
  })
  const approval = options.approval === undefined ? APPROVED : options.approval
  const pinnedTag = options.pinnedTag === undefined ? APPROVED.releaseTag : options.pinnedTag
  const coordinator = new MercuryMigrationCoordinator({
    journal: new MercuryMigrationJournal(root),
    registry,
    profiles: service,
    supervisors,
    release: () => ({
      pinnedTag,
      installedVersion: pinnedTag !== null && installed ? '0.3.0' : null
    }),
    approval: () => approval,
    capabilities: () => ['mercury-runtime.v1', 'mercury-profiles.v1', 'mercury-migration.v1'],
    quirkyVersion: () => '2026.1213.0',
    installCohort: () => (options.installCohort === undefined ? 'existing' : options.installCohort),
    now
  })
  return { root, service, registry, coordinator, supervisors, events, ledger }
}

async function makeReady(f: Fixture, slot: MercuryProfileSlot): Promise<void> {
  const id = slot.role === 'bot' ? slot.botId : 'avatar'
  const key = id === 'avatar' ? KEYS.avatar : id === 'bot-1' ? KEYS['bot-1'] : KEYS['bot-2']
  await f.service.setCredential(slot, key)
  await f.service.setConsent(slot, MERCURY_API_CONSENT_REVISION, true)
}

const keysOf = (f: Fixture) => f.coordinator.status().slots.map((slot) => slot.profileKey)

/** One call the profile's owner reserved and hasn't settled, as the relay records it. */
function reserveCall(
  f: Fixture,
  slot: MercuryProfileSlot,
  connection: Pick<MercuryGrantRequest, 'provider' | 'billing'> = {}
): { profileKey: string; attemptId: string; reservedMicros: number } {
  const profileKey = mercuryProfileKey(f.service.ref(slot))
  const grant = f.ledger.mintGrant({
    profileKey,
    launchId: 'launch-1',
    actor: slot.role === 'bot' ? `bot:${slot.botId}` : 'avatar',
    role: slot.role,
    trigger: 'owner',
    sessionId: 'sess_01',
    submissionId: randomUUID(),
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    model: 'claude-sonnet-5-5',
    ...connection
  })
  if ('refused' in grant) {
    throw new Error(grant.refused)
  }
  const reserved = f.ledger.reserve({
    profileKey,
    launchId: 'launch-1',
    grantToken: grant.token,
    sessionId: 'sess_01',
    admissionId: 'adm_01',
    callId: randomUUID(),
    attemptId: randomUUID(),
    callKind: 'turn',
    parentCallId: null,
    model: 'claude-sonnet-5-5',
    shape: SHAPE
  })
  if (!reserved.ok) {
    throw new Error(reserved.reason)
  }
  return {
    profileKey,
    attemptId: reserved.attemptId,
    reservedMicros: reserved.reservedMicros
  }
}

/** The record on disk is replaced by bytes no Quirky can read, as a corrupt update leaves it. */
async function breakLedger(f: Fixture): Promise<void> {
  exitLedger(f)
  const spend = join(f.root, 'spend')
  await Promise.all(
    ['spend.db-wal', 'spend.db-shm'].map((name) => rm(join(spend, name), { force: true }))
  )
  await writeFile(join(spend, 'spend.db'), 'not a spending record')
}

/** The process holding the record exits without settling, as a crash or quit leaves it. */
function exitLedger(f: Fixture): void {
  f.ledger.release()
  ledgers.delete(f.ledger)
}

describe('Mercury migration', () => {
  it('lets an existing user decline: nothing moves, Claude history stays, and the offer stops', async () => {
    const f = await fixture()
    const before = structuredClone([...f.supervisors.claudeHistory])
    expect(f.coordinator.status()).toMatchObject({
      stage: 'default',
      decision: 'undecided',
      offer: true,
      defaultEngine: 'claude'
    })

    const declined = await f.coordinator.decline()

    expect(declined).toMatchObject({ decision: 'declined', offer: false, defaultEngine: 'claude' })
    expect(declined.slots.every((slot) => slot.engine === 'claude')).toBe(true)
    expect(f.supervisors.switches).toEqual([])
    expect([...f.supervisors.claudeHistory]).toEqual(before)
    // a decline survives a restart
    const again = await fixture({ root: f.root })
    expect(again.coordinator.status()).toMatchObject({ decision: 'declined', offer: false })
  })

  it('moves only ready, idle, reviewed profiles and leaves the rest on Claude with a reason', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await makeReady(f, bot('bot-1'))
    f.supervisors.busy.add('bot-1')
    const reviewed = keysOf(f)

    const status = await f.coordinator.migrate(reviewed)

    const run = status.lastRun
    expect(run?.phase).toBe('done')
    expect(run?.slots.map((slot) => [slot.botId ?? 'avatar', slot.result, slot.block])).toEqual([
      ['avatar', 'moved', null],
      ['bot-1', 'busy', null],
      ['bot-2', 'blocked', 'credential-missing']
    ])
    expect(status.decision).toBe('migrated')
    expect(f.service.engine(avatar)).toBe('mercury')
    expect(f.service.engine(bot('bot-1'))).toBe('claude')
    expect(f.service.engine(bot('bot-2'))).toBe('claude')
    // the switch never touched Claude's own conversations
    expect(f.supervisors.claudeHistory.get('avatar')).toEqual(['avatar-claude-1'])

    // running it again continues: the busy bot is idle now
    f.supervisors.busy.clear()
    const continued = await f.coordinator.migrate(keysOf(f))
    expect(continued.lastRun?.slots.map((slot) => slot.result)).toEqual([
      'unchanged',
      'moved',
      'blocked'
    ])
  })

  it('refuses the whole move until a signed release is pinned, approved and installed', async () => {
    const cases = [
      { options: { pinnedTag: null, approval: null }, expected: 'release-not-qualified' },
      { options: { approval: null }, expected: 'release-not-approved' },
      { options: { installed: false }, expected: 'runtime-not-installed' }
    ] as const
    for (const { options, expected } of cases) {
      const f = await fixture(options)
      await makeReady(f, avatar)
      await expect(f.coordinator.migrate(keysOf(f))).rejects.toBeInstanceOf(
        MercuryMigrationRefusedError
      )
      // one profile's own engine control meets the same gates
      await expect(f.coordinator.switchOne(avatar, 'mercury')).rejects.toBeInstanceOf(
        MercuryMigrationRefusedError
      )
      expect(f.coordinator.status().blockers).toContain(expected)
      expect(f.service.engine(avatar)).toBe('claude')
      expect(f.supervisors.switches).toEqual([])
    }
  })

  it('keeps the preview stage opt-in: no choice of Mercury until this host joins the preview', async () => {
    const f = await fixture({ approval: { ...APPROVED, stage: 'preview' } })
    await makeReady(f, avatar)
    expect(f.coordinator.status()).toMatchObject({ stage: 'preview', offer: false })
    await expect(f.coordinator.switchOne(avatar, 'mercury')).rejects.toBeInstanceOf(
      MercuryMigrationRefusedError
    )
    await expect(f.coordinator.migrate(keysOf(f))).rejects.toThrow(/preview/)

    await f.coordinator.setPreview(true)
    expect(f.coordinator.status().offer).toBe(true)
    await f.coordinator.switchOne(avatar, 'mercury')
    expect(f.service.engine(avatar)).toBe('mercury')
    // leaving the preview never moves anything back by itself
    await expect(f.coordinator.setPreview(false)).rejects.toThrow(/back to Claude/)
    expect(f.service.engine(avatar)).toBe('mercury')
  })

  it('refuses a per-profile switch while that supervisor has a turn running', async () => {
    const f = await fixture()
    f.supervisors.busy.add('avatar')
    await expect(f.coordinator.switchOne(avatar, 'mercury')).rejects.toBeInstanceOf(
      MercurySupervisorBusyError
    )
    expect(f.service.engine(avatar)).toBe('claude')
    expect(f.coordinator.status().lastRun?.slots[0]?.result).toBe('busy')
  })

  it('starts new profiles on Mercury only after you migrated, and on Claude again after rollback', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await f.coordinator.migrate(keysOf(f))
    // the bots that existed stay where the migration left them
    expect(f.service.engine(bot('bot-2'))).toBe('claude')
    f.supervisors.bots.set('bot-3', 'Newcomer')
    expect(f.service.engine(bot('bot-3'))).toBe('mercury')
    // and a new one with no key is blocked rather than run on Claude
    expect(f.service.readiness(bot('bot-3'))).toEqual({
      state: 'blocked',
      reason: 'credential-missing'
    })

    await f.coordinator.rollback(false)
    f.supervisors.bots.set('bot-4', 'Later')
    expect(f.coordinator.status().defaultEngine).toBe('claude')
    expect(f.service.engine(bot('bot-4'))).toBe('claude')
  })

  it.each([true, false])(
    'keeps fresh, existing and unknown installs on Claude without Mercury setup (installed: %s)',
    async (installed) => {
      for (const installCohort of ['fresh', 'existing', null] as const) {
        const f = await fixture({ installCohort, installed })
        expect(f.coordinator.status()).toMatchObject({
          stage: 'default',
          defaultEngine: 'claude',
          offer: true
        })
        expect(f.service.engine(avatar)).toBe('claude')
        expect(f.service.engine(bot('bot-1'))).toBe('claude')
        expect(f.registry.get(avatar).consent).toBeNull()
        expect(f.events).toEqual([])
        expect(f.supervisors.switches).toEqual([])
      }
    }
  )

  it('keeps Claude on preview and unsupported fresh installs', async () => {
    const preview = await fixture({
      installCohort: 'fresh',
      approval: { ...APPROVED, stage: 'preview' }
    })
    expect(preview.service.engine(avatar)).toBe('claude')
    const unsupported = await fixture({ installCohort: 'fresh', pinnedTag: null })
    expect(unsupported.service.engine(avatar)).toBe('claude')
  })

  it("keeps a new install's default through later slots and a reset, and Claude after a decline or rollback", async () => {
    const f = await fixture({ installCohort: 'fresh', installed: false })
    expect(f.service.engine(avatar)).toBe('claude')
    const installed = await fixture({ root: f.root, installCohort: 'fresh', installed: true })
    expect(installed.service.engine(avatar)).toBe('claude')
    installed.supervisors.bots.set('bot-3', 'Newcomer')
    expect(installed.service.engine(bot('bot-3'))).toBe('claude')
    await installed.service.reset(bot('bot-3'), 0)
    expect(installed.service.engine(bot('bot-3'))).toBe('claude')
    expect(installed.registry.get(bot('bot-3')).consent).toBeNull()

    await f.coordinator.decline()
    f.supervisors.bots.set('bot-4', 'Later')
    expect(f.service.engine(bot('bot-4'))).toBe('claude')

    const g = await fixture({ installCohort: 'fresh' })
    await makeReady(g, avatar)
    await g.coordinator.migrate(keysOf(g))
    await g.coordinator.rollback(false)
    g.supervisors.bots.set('bot-5', 'After')
    expect(g.coordinator.status().defaultEngine).toBe('claude')
    expect(g.service.engine(bot('bot-5'))).toBe('claude')
  })

  it('preserves a saved Mercury choice on a fresh install even when the runtime is missing', async () => {
    const f = await fixture({ installCohort: 'fresh' })
    await makeReady(f, avatar)
    await f.coordinator.switchOne(avatar, 'mercury')
    const restarted = await fixture({ root: f.root, installCohort: 'fresh', installed: false })
    expect(restarted.coordinator.status().defaultEngine).toBe('claude')
    expect(restarted.service.engine(avatar)).toBe('mercury')
    expect(restarted.service.readiness(avatar)).toEqual({
      state: 'blocked',
      reason: 'runtime-unavailable'
    })
    expect(restarted.supervisors.switches).toEqual([])
  })

  it('rolls back without gates, keeps unsettled Mercury turns in their store and never replays them', async () => {
    let unsettled = 0
    const f = await fixture({ unsettled: async () => unsettled })
    await makeReady(f, avatar)
    await makeReady(f, bot('bot-1'))
    await f.coordinator.migrate(keysOf(f))
    unsettled = 2
    f.supervisors.busy.add('bot-1')

    const waiting = await f.coordinator.rollback(false)
    expect(waiting.lastRun?.slots.map((slot) => [slot.botId ?? 'avatar', slot.result])).toEqual([
      ['avatar', 'moved'],
      ['bot-1', 'busy']
    ])
    // one profile still on Mercury: the decision stands until every one has left
    expect(waiting.decision).toBe('migrated')
    expect(f.service.engine(bot('bot-1'))).toBe('mercury')

    const stopped = await f.coordinator.rollback(true)
    expect(stopped.decision).toBe('rolled-back')
    expect(stopped.lastRun?.slots).toEqual([
      expect.objectContaining({
        botId: 'bot-1',
        result: 'moved',
        ambiguous: 2,
        stopConfirmed: true
      })
    ])
    // the owner drained and its store stayed; nothing was sent to Claude
    const key = mercuryProfileKey(f.service.ref(bot('bot-1')))
    expect(f.events).toContain(`retire ${key}`)
    expect(f.supervisors.claudeHistory.get('bot-1')).toEqual(['bot-1-claude-1', 'bot-1-claude-2'])
    // the key and consent stay with the profile for a later return
    expect(f.service.status(bot('bot-1'))).toMatchObject({
      engine: 'claude',
      credential: { present: true },
      consent: { revision: MERCURY_API_CONSENT_REVISION }
    })
  })

  it('lists a used-up limit and an unreadable spending record as slot blockers, apart from unattended readiness', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await makeReady(f, bot('bot-1'))
    f.service.spending.setLimit(avatar, 'day', 0, null)

    const plan = f.coordinator.status().slots
    expect(
      plan.map((slot) => [
        slot.botId ?? 'avatar',
        slot.block,
        slot.spendBlock?.reason ?? null,
        slot.unattendedReady
      ])
    ).toEqual([
      ['avatar', null, 'spend-limit-reached', false],
      ['bot-1', null, null, false],
      ['bot-2', 'credential-missing', null, false]
    ])
    expect(plan[0]?.spendBlock).toEqual({
      reason: 'spend-limit-reached',
      retryAt: expect.any(Number)
    })

    // a used-up limit keeps its profile on Claude; unattended readiness never holds a move back
    const moved = await f.coordinator.migrate(keysOf(f))
    expect(
      moved.lastRun?.slots.map((slot) => [slot.botId ?? 'avatar', slot.result, slot.block])
    ).toEqual([
      ['avatar', 'blocked', 'spend-limit-reached'],
      ['bot-1', 'moved', null],
      ['bot-2', 'blocked', 'credential-missing']
    ])
    expect(f.service.engine(avatar)).toBe('claude')
    expect(f.coordinator.diagnostics().profiles[0]).toMatchObject({
      spendBlock: 'spend-limit-reached',
      unattendedReady: false
    })

    // a record nobody can read stops every move to Mercury, and moving back still works
    await breakLedger(f)
    expect(f.coordinator.status().slots.map((slot) => slot.spendBlock?.reason ?? null)).toEqual([
      'spend-record-unavailable',
      'spend-record-unavailable',
      'spend-record-unavailable'
    ])
    const back = await f.coordinator.rollback(false)
    expect(back.decision).toBe('rolled-back')
    // the pause stopped the owner and closed its routes; only the record couldn't take it
    const left = mercuryProfileKey(f.service.ref(bot('bot-1')))
    expect(back.lastRun?.slots).toEqual([
      expect.objectContaining({
        botId: 'bot-1',
        result: 'moved',
        ambiguous: 0,
        unresolved: null,
        stopConfirmed: true
      })
    ])
    expect(f.events).toEqual(expect.arrayContaining([`close ${left}`, `retire ${left}`]))
    expect(f.service.engine(bot('bot-1'))).toBe('claude')
    // nothing restores it while the record can't be read: it stays paused and admits no turn
    expect(f.service.status(bot('bot-1')).paused).toBe(true)
    expect(() => f.service.openOwnerTurn(bot('bot-1'), 'after-rollback')).toThrow(
      MercuryProfileRefusedError
    )
  })

  it('reports a stop it could not confirm, leaves the spend unknown and says how to recover', async () => {
    let ownerStops = true
    const f = await fixture({ ownerStops: () => ownerStops })
    await makeReady(f, avatar)
    await f.coordinator.migrate(keysOf(f))
    ownerStops = false

    const back = await f.coordinator.rollback(false)
    expect(back.lastRun?.slots).toEqual([
      expect.objectContaining({
        botId: null,
        result: 'moved',
        unresolved: null,
        stopConfirmed: false
      })
    ])
    // the registry pause still holds, so no new turn is admitted while the owner may be serving
    expect(f.service.status(avatar).paused).toBe(true)
    expect(() => f.service.openOwnerTurn(avatar, 'after-rollback')).toThrow(
      MercuryProfileRefusedError
    )
    expect(f.coordinator.diagnostics().recoverySteps).toContain(
      "Quit and reopen Quirky so every Mercury owner stops; Quirky couldn't confirm one stopped when it left Mercury."
    )
  })

  it('records the spend each profile still holds when it leaves, and never releases it across a crash, a restart or a reset', async () => {
    const supervisors = new FakeSupervisors()
    const f = await fixture({ supervisors })
    await makeReady(f, avatar)
    await makeReady(f, bot('bot-1'))
    await f.coordinator.migrate(keysOf(f))
    const avatarCall = reserveCall(f, avatar)
    const botCall = reserveCall(f, bot('bot-1'))
    supervisors.crashBefore = 'bot-1'
    await expect(f.coordinator.rollback(false)).rejects.toThrow('the process died')

    // the avatar left holding its call, recorded as the record showed it then
    const [avatarLeft, botPending] = f.coordinator.status().lastRun?.slots ?? []
    expect(avatarLeft).toMatchObject({ botId: null, result: 'moved' })
    expect(avatarLeft?.unresolved).toEqual(f.ledger.unresolved(avatarCall.profileKey))
    expect(avatarLeft?.unresolved?.heldMicros).toBe(avatarCall.reservedMicros)
    expect(botPending).toMatchObject({ botId: 'bot-1', result: 'pending', unresolved: null })

    // the process exits without settling: both calls turn uncertain, and stay held
    exitLedger(f)
    supervisors.crashBefore = null
    const restarted = await fixture({ root: f.root, supervisors })
    const interrupted = restarted.coordinator.status().lastRun
    expect(interrupted?.phase).toBe('interrupted')
    expect(interrupted?.slots[0]?.unresolved).toEqual(avatarLeft?.unresolved)
    const uncertain = (reservedMicros: number) => ({
      inFlightCalls: 0,
      uncertainCalls: 1,
      heldMicros: reservedMicros
    })
    expect(restarted.ledger.unresolved(avatarCall.profileKey)).toEqual(
      uncertain(avatarCall.reservedMicros)
    )

    // continuing moves only the bot, records what it holds now, and keeps the earlier record
    const continued = await restarted.coordinator.rollback(false)
    expect(continued.decision).toBe('rolled-back')
    expect(continued.lastRun?.slots).toEqual([
      expect.objectContaining({
        profileKey: botCall.profileKey,
        result: 'moved',
        unresolved: uncertain(botCall.reservedMicros)
      })
    ])
    const [, settledRun] = restarted.coordinator.diagnostics().runs
    expect(settledRun?.phase).toBe('done')
    expect(settledRun?.slots[0]?.unresolved).toEqual(avatarLeft?.unresolved)

    // a reset gives the bot a new key and store; the old key's held spend stays counted
    const reviewedBeforeReset = keysOf(restarted)
    await restarted.service.reset(bot('bot-1'), 0)
    const afterReset = restarted.coordinator.status().slots.find((slot) => slot.botId === 'bot-1')
    expect(afterReset?.profileKey).not.toBe(botCall.profileKey)
    expect(restarted.ledger.unresolved(botCall.profileKey)).toEqual(
      uncertain(botCall.reservedMicros)
    )
    expect(restarted.ledger.unresolved(afterReset?.profileKey ?? '')).toEqual({
      inFlightCalls: 0,
      uncertainCalls: 0,
      heldMicros: 0
    })
    // a plan reviewed before the reset never moves the new store
    await makeReady(restarted, bot('bot-1'))
    const again = await restarted.coordinator.migrate(reviewedBeforeReset)
    expect(again.lastRun?.slots.map((slot) => [slot.botId ?? 'avatar', slot.result])).toEqual([
      ['avatar', 'moved'],
      ['bot-1', 'unchanged'],
      ['bot-2', 'blocked']
    ])
    expect(restarted.ledger.unresolved(avatarCall.profileKey)).toEqual(
      uncertain(avatarCall.reservedMicros)
    )
  })

  it('moves every profile back when a call of unknown cost never settled, and keeps that on record', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await makeReady(f, bot('bot-1'))
    await f.coordinator.migrate(keysOf(f))
    const unpriced = reserveCall(f, avatar, {
      provider: 'openrouter',
      billing: { kind: 'token' }
    })
    f.ledger.settle(unpriced.attemptId, null)

    const back = await f.coordinator.rollback(false)
    expect(back.decision).toBe('rolled-back')
    expect(back.lastRun?.phase).toBe('done')
    expect(back.slots.map((slot) => slot.engine)).toEqual(['claude', 'claude', 'claude'])

    const restarted = await fixture({ root: f.root })
    expect(restarted.coordinator.status().lastRun?.slots).toEqual([
      expect.objectContaining({
        profileKey: unpriced.profileKey,
        result: 'moved',
        unresolved: { inFlightCalls: 0, uncertainCalls: 1, heldMicros: 0, unknownCost: true }
      }),
      expect.objectContaining({ botId: 'bot-1', result: 'moved' })
    ])
  })

  it('finds a run cut short by a crash as interrupted after restart and never finishes it alone', async () => {
    const supervisors = new FakeSupervisors()
    const f = await fixture({ supervisors })
    await makeReady(f, avatar)
    await makeReady(f, bot('bot-1'))
    supervisors.crashBefore = 'bot-1'
    await expect(f.coordinator.migrate(keysOf(f))).rejects.toThrow('the process died')

    supervisors.crashBefore = null
    const restarted = await fixture({ root: f.root, supervisors })
    const status = restarted.coordinator.status()
    expect(status.lastRun).toMatchObject({ phase: 'interrupted', direction: 'to-mercury' })
    expect(status.blockers).toContain('run-interrupted')
    expect(status.lastRun?.slots.map((slot) => slot.result)).toEqual([
      'moved',
      'pending',
      'pending'
    ])
    // restart moved nothing further
    expect(restarted.service.engine(avatar)).toBe('mercury')
    expect(restarted.service.engine(bot('bot-1'))).toBe('claude')
    expect(supervisors.switches).toEqual(['avatar->mercury'])

    // continuing moves only what is left, and each profile moves once
    const continued = await restarted.coordinator.migrate(keysOf(restarted))
    expect(continued.blockers).not.toContain('run-interrupted')
    expect(supervisors.switches).toEqual(['avatar->mercury', 'bot-1->mercury'])
  })

  it('recovers from a corrupt update: unreadable records fail closed, then rollback sets them aside', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await f.coordinator.migrate(keysOf(f))
    const oldKey = mercuryProfileKey(f.service.ref(avatar))
    await writeFile(join(f.root, 'quirky-profiles.json'), '{"version":2,')
    await writeFile(join(f.root, 'mercury-migration.json'), '{"version":9}')

    const broken = await fixture({ root: f.root })
    expect(broken.coordinator.status().blockers).toEqual(
      expect.arrayContaining(['profiles-unreadable', 'journal-unreadable'])
    )
    await expect(broken.coordinator.migrate([])).rejects.toBeInstanceOf(
      MercuryMigrationRefusedError
    )

    const recovered = await broken.coordinator.rollback(false)
    expect(recovered.blockers).not.toContain('profiles-unreadable')
    expect(recovered.blockers).not.toContain('journal-unreadable')
    expect(recovered.decision).toBe('rolled-back')
    expect(broken.service.engine(avatar)).toBe('claude')
    // both unreadable files and the old profile's sealed key are kept, never deleted
    const kept = await readdir(f.root)
    expect(kept.some((name) => name.startsWith('quirky-profiles.json.unreadable-'))).toBe(true)
    expect(kept.some((name) => name.startsWith('mercury-migration.json.unreadable-'))).toBe(true)
    expect(mercuryProfileKey(broken.service.ref(avatar))).not.toBe(oldKey)
  })

  it('treats a migration record from a newer Quirky as unreadable instead of writing over it', async () => {
    const f = await fixture()
    const newer = JSON.stringify({ version: 2, decision: 'migrated', runs: [], extra: true })
    await writeFile(join(f.root, 'mercury-migration.json'), newer)
    const older = await fixture({ root: f.root })
    expect(older.coordinator.status()).toMatchObject({ offer: false, defaultEngine: 'claude' })
    expect(older.coordinator.status().blockers).toContain('journal-unreadable')
    await expect(older.coordinator.decline()).rejects.toThrow()
    expect(await readFile(join(f.root, 'mercury-migration.json'), 'utf8')).toBe(newer)
  })

  it('treats a user who chose Mercury per profile before migrations existed as upgraded, not new', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    f.service.setEngine(avatar, 'mercury')
    const upgraded = await fixture({ root: f.root })
    const status = upgraded.coordinator.status()
    expect(status).toMatchObject({ decision: 'undecided', offer: true, lastRun: null })
    expect(status.slots.find((slot) => slot.role === 'avatar')?.engine).toBe('mercury')

    const migrated = await upgraded.coordinator.migrate(keysOf(upgraded))
    expect(migrated.decision).toBe('migrated')
    expect(migrated.lastRun?.slots[0]).toMatchObject({ from: 'mercury', result: 'unchanged' })
    expect(upgraded.supervisors.switches).toEqual([])
  })

  it('skips a profile that appeared after you reviewed the plan', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    const reviewed = keysOf(f).slice(0, 1)
    await makeReady(f, bot('bot-1'))
    const status = await f.coordinator.migrate(reviewed)
    expect(status.lastRun?.slots.find((slot) => slot.botId === 'bot-1')?.result).toBe('unchanged')
    expect(f.service.engine(bot('bot-1'))).toBe('claude')
  })

  it('rolls back when the runtime has gone missing since the migration', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await f.coordinator.migrate(keysOf(f))
    const missing = await fixture({ root: f.root, installed: false, pinnedTag: null })
    expect(missing.coordinator.status().blockers).toContain('release-not-qualified')
    const status = await missing.coordinator.rollback(false)
    expect(status.decision).toBe('rolled-back')
    expect(missing.service.engine(avatar)).toBe('claude')
  })

  it('exports diagnostics with correlation ids and recovery steps but no key, name or path', async () => {
    const f = await fixture()
    await makeReady(f, avatar)
    await f.coordinator.migrate(keysOf(f))
    const report: MercuryMigrationDiagnostics = f.coordinator.diagnostics()
    const text = JSON.stringify(report)

    expect(report).toMatchObject({
      kind: 'quirky-mercury-migration-diagnostics',
      quirkyVersion: '2026.1213.0',
      runtime: { pinnedTag: 'mercury-v0.3.0', installedVersion: '0.3.0', available: true },
      rollout: { stage: 'default', approvalTag: 'mercury-v0.3.0', decision: 'migrated' }
    })
    expect(report.runtime.capabilityDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(report.runs[0]?.correlationId).toMatch(/^[0-9a-f-]{36}$/)
    // the bots still need their own keys, and the report says so without naming them
    expect(report.recoverySteps).toContain('Add an Anthropic API key for this profile.')
    for (const secret of [...Object.values(KEYS), 'sk-ant', f.root, 'Helper']) {
      expect(text).not.toContain(secret)
    }
    const fingerprint = f.service.status(avatar).credential.fingerprint
    expect(fingerprint).not.toBeNull()
    expect(text).not.toContain(String(fingerprint))
    expect(report.profiles[0]).toMatchObject({ role: 'avatar', engine: 'mercury', block: null })
  })
})
