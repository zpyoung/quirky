// Sessions against a real Mercury owner: the pinned, qualified unsigned build that
// tests/tools/mercury-real-owner/fetch-qualified-gateway.sh checks by digest, a deterministic
// loopback model, and the real supervisor and owner process. Only the no-secret CI job sets
// MERCURY_REAL_GATEWAY; elsewhere this suite skips. The product never installs this build.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnProcess } from '@quirky/process-host'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { FakeMercuryModel } from './__fixtures__/fake-mercury-model'
import { LossyMercuryRelay } from './__fixtures__/lossy-mercury-relay'
import type { MercuryChatUpdate } from './mercury-chat-projection'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import { MercuryOwnerProcess } from './mercury-owner-process'
import {
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from './mercury-profile-store'
import { MercuryRuntimeManager } from './mercury-runtime-manager'
import type { MercuryManifest } from './mercury-runtime-release'
import { MercuryUnconfirmedSendError } from './mercury-chat-submissions'
import { MercurySessionService } from './mercury-session-service'
import { newMercuryAdmission, type MercuryStoredAdmission } from './mercury-session-store'
import { BotDatabase } from '../bots/bot-database'
import { botReceiptFromEvidence } from '../bots/bot-delivery-receipts'
import { BotDeliveryStore } from '../bots/bot-delivery-store'
import { botDeliveryOperationId } from '../bots/bot-delivery-ids'
import { mercurySubmissionIdFor } from '../mercury-supervisor/mercury-supervisor-receipts'

const BINARY = process.env.MERCURY_REAL_GATEWAY
const PIN: unknown = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../tests/tools/mercury-real-owner/qualified-unsigned-gateway.json',
        import.meta.url
      )
    ),
    'utf8'
  )
)
const PINNED_SHA256 = pinnedBinaryDigest(PIN)
const REF = { executionHostId: 'ci', quirkyProfileId: 'real-gateway', role: 'avatar' } as const
const RELAYED_REF = {
  executionHostId: 'ci',
  quirkyProfileId: 'real-gateway-relayed',
  role: 'avatar'
} as const
const DELIVERY_REF = {
  executionHostId: 'ci',
  quirkyProfileId: 'real-gateway-bot-delivery',
  role: 'avatar'
} as const
const API_KEY = `mq-fixture-key-${createHash('sha256').update(String(Date.now())).digest('hex').slice(0, 16)}`

function manifest(size: number): MercuryManifest {
  return {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    version: '0.3.0',
    target: 'aarch64-apple-darwin',
    fork: {
      repository: 'zpyoung/mercury-hermes-rust-rewrite',
      sha: '3ad0896971c384471c4407f20d90213875b61f76'
    },
    wireContract: { name: 'hermes-gateway-v1', version: '0.3.0' },
    runtimeAuthorization: {
      contract: 'execution-policy-v1',
      required: true,
      supportedVersions: [1]
    },
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema: { min: 1, max: 1 },
    archive: { name: 'mercury-gateway-quirky-managed-0.3.0.tar.gz', sha256: PINNED_SHA256, size },
    binary: {
      path: 'hermes-gateway',
      sha256: PINNED_SHA256,
      size,
      identifier: 'unsigned-protocol-build',
      teamId: 'UNSIGNED00',
      hardenedRuntime: true
    },
    files: [{ path: 'hermes-gateway', sha256: PINNED_SHA256, size }]
  }
}

function pinnedBinaryDigest(pin: unknown): string {
  const binary = typeof pin === 'object' && pin !== null && 'binary' in pin ? pin.binary : null
  const digest =
    typeof binary === 'object' && binary !== null && 'sha256' in binary ? binary.sha256 : null
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error('the qualified gateway pin names no binary digest')
  }
  return digest
}

/** A profile that never reaches past loopback: no plugin updates, local notes for memory. */
async function prepareProfile(mercuryRoot: string, ref: MercuryProfileRef): Promise<void> {
  const paths = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(ref))
  await mkdir(paths.dataDir, { recursive: true, mode: 0o700 })
  await writeFile(
    join(paths.dataDir, 'agent-settings.json'),
    JSON.stringify({ plugin_auto_update: false, memory_provider: 'notes', approval_mode: 'smart' }),
    { mode: 0o600 }
  )
}

/** A Bot delivery claimed and marked as dispatching, as the drain leaves one mid-send. */
function dispatchingDelivery(deliveries: BotDeliveryStore, occurrenceKey: string) {
  deliveries.intake({
    botId: 'bot-ci',
    occurrenceKey,
    source: 'wait',
    trigger: { botId: 'bot-ci', kind: 'timer', askedBy: 'timer', title: 'Wake', text: 'Wake' }
  })
  const [waiting] = deliveries.list('bot-ci', ['ready'])
  const claimed = waiting && deliveries.claim(waiting, 'drain_ci', 120_000)
  if (!claimed || !deliveries.dispatching(claimed, occurrenceKey, null, 'mercury')) {
    throw new Error('the delivery could not be claimed')
  }
  return claimed
}

async function admissionOf(
  read: () => Promise<MercuryStoredAdmission[]>,
  submissionId: string,
  settled: (admission: MercuryStoredAdmission) => boolean,
  what: string
): Promise<MercuryStoredAdmission> {
  const deadline = Date.now() + 120_000
  for (;;) {
    const admission = (await read()).find((entry) => entry.submissionId === submissionId)
    if (admission && settled(admission)) {
      return admission
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function sha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

async function until(check: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** The lease as callers get it, recording each ticket it mints so the test can look for leaks. */
function recordingLease(lease: MercuryOwnerLease, tickets: string[]): MercuryOwnerLease {
  return {
    get profileId() {
      return lease.profileId
    },
    get instanceId() {
      return lease.instanceId
    },
    get authorityEpoch() {
      return lease.authorityEpoch
    },
    get runtimeVersion() {
      return lease.runtimeVersion
    },
    get websocketUrl() {
      return lease.websocketUrl
    },
    get retired() {
      return lease.retired
    },
    mintPrivateTicket: async () => {
      const ticket = await lease.mintPrivateTicket()
      tickets.push(ticket.ticket)
      return ticket
    },
    hold: (reason) => lease.hold(reason),
    onRetired: (listener) => lease.onRetired(listener),
    release: () => lease.release()
  }
}

describe.skipIf(!BINARY || process.platform !== 'darwin')(
  'Mercury sessions on a real owner',
  () => {
    const model = new FakeMercuryModel()
    const owners: MercuryOwnerProcess[] = []
    const tickets: string[] = []
    const diagnostics: string[] = []
    let root = ''
    let workspace = ''
    let manager: MercuryRuntimeManager
    let service: MercurySessionService

    beforeAll(async () => {
      const binary = BINARY ?? ''
      expect(await sha256(binary)).toBe(PINNED_SHA256)
      for (const method of ['warn', 'error', 'info', 'log'] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          diagnostics.push(args.map(String).join(' '))
        })
      }
      await model.listen()
      // a short root keeps the owner's control socket path bindable
      root = await mkdtemp('/private/tmp/mqs-')
      workspace = join(root, 'workspace')
      await mkdir(workspace)
      const release = join(root, 'release', '0.3.0')
      await mkdir(release, { recursive: true })
      await symlink(binary, join(release, 'hermes-gateway'))
      const mercuryRoot = join(root, 'mercury')
      const pinned = manifest((await readFile(binary)).byteLength)
      await prepareProfile(mercuryRoot, REF)
      await prepareProfile(mercuryRoot, RELAYED_REF)
      await prepareProfile(mercuryRoot, DELIVERY_REF)
      manager = new MercuryRuntimeManager({
        mercuryRoot,
        host: { platform: 'darwin', arch: 'arm64', quirkyVersion: '2026.1213.0' },
        pinnedManifest: () => pinned,
        installedRelease: () => ({ folder: release, version: '0.3.0', current: true }),
        releaseFolder: () => release,
        // protocol tests pin the unsigned build by digest; signed verification is the product's
        verifyLaunch: async (folder, expected) => {
          if ((await sha256(join(folder, expected.binary.path))) !== expected.binary.sha256) {
            throw new Error('the pinned Mercury test build changed')
          }
        },
        startOwner: async (launch) => {
          const owner = await MercuryOwnerProcess.start({
            ...launch,
            spawn: (spec) =>
              spawnProcess({
                ...spec,
                env: {
                  ...spec.env,
                  HERMES_RUST_BASE_URL: model.baseUrl,
                  HERMES_RUST_MODEL: 'mq-fixture',
                  HERMES_RUST_API_KEY: API_KEY
                }
              })
          })
          owners.push(owner)
          return owner
        },
        drainGraceMs: 3_000
      })
      service = new MercurySessionService({
        mercuryRoot,
        acquire: async (ref) => recordingLease(await manager.acquire(ref), tickets)
      })
    }, 120_000)

    afterAll(async () => {
      model.releaseHung()
      await service?.shutdown()
      await manager?.shutdown()
      await model.close()
      vi.restoreAllMocks()
      if (root) {
        await rm(root, { recursive: true, force: true })
      }
    }, 60_000)

    function client() {
      return service.client(REF, {
        policyId: 'quirky-avatar-ci',
        revision: 1,
        actor: 'quirky-host',
        role: 'avatar',
        tools: [{ name: 'terminal', source: 'builtin', required: false }]
      })
    }

    it('streams a turn through the policy-bound private socket and renders one terminal result', async () => {
      const chat = await (await client()).chat('hello', { title: 'Hello', cwd: workspace })
      const updates: MercuryChatUpdate[] = []
      chat.subscribe((batch) => updates.push(...batch))
      const sent = await chat.submit('[[mq:hello]] Say hello.')
      expect(sent.state).toBe('admitted')
      await until(() => chat.admissions()[0]?.state === 'terminal', 'the terminal receipt')
      await until(() => updates.some((update) => update.kind === 'turn-ended'), 'the ending')
      expect(updates.filter((update) => update.kind === 'turn-ended')).toHaveLength(1)
      const message = chat.rows().find((row) => row.body.kind === 'message')
      expect(message?.body).toMatchObject({
        blocks: [{ type: 'text', text: 'Hello from the fixture.' }]
      })
      expect(model.forScenario('hello')).toHaveLength(1)
    }, 120_000)

    it('runs a granted tool once, answering its approval at the offered prompt and generation', async () => {
      const chat = await (await client()).chat('tool', { title: 'Tool', cwd: workspace })
      await chat.submit('[[mq:terminal]] Record it once.')
      await until(
        () => chat.openPrompts().length > 0 || chat.admissions()[0]?.state === 'terminal',
        'an approval or the result'
      )
      const [prompt] = chat.openPrompts()
      if (prompt) {
        expect(prompt.executionGeneration).toBe(chat.admissions()[0]?.executionGeneration)
        await chat.respondToApproval(prompt.promptId, 'once')
      }
      await until(() => chat.admissions()[0]?.state === 'terminal', 'the tool turn')
      expect(
        chat
          .rows()
          .some(
            (row) => row.body.kind === 'message' && JSON.stringify(row.body).includes('TOOL_RAN')
          )
      ).toBe(true)
      expect(await readFile(join(workspace, 'side-effect.txt'), 'utf8')).toBe('ran')
    }, 120_000)

    it('keeps a turn the owner lost in a crash unknown, never resubmits it, and settles it only on request', async () => {
      const chat = await (await client()).chat('crash', { title: 'Crash', cwd: workspace })
      const sent = await chat.submit('[[mq:slow]] Wait for me.')
      await until(() => model.forScenario('slow').length === 1, 'the model request')
      const owner = owners.at(-1)
      const firstInstance = owner?.identity.instanceId
      process.kill(owner?.pid ?? 0, 'SIGKILL')
      await until(
        () => chat.admissions()[0]?.state === 'unknown',
        'the unknown outcome after restart'
      )
      expect(owners.at(-1)?.identity.instanceId).not.toBe(firstInstance)
      model.releaseHung()
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      expect(model.forScenario('slow')).toHaveLength(1)
      expect(chat.admissions()[0]?.state).toBe('unknown')
      expect(chat.rows().map((row) => row.body)).toContainEqual(
        expect.objectContaining({ kind: 'turn', state: 'unverifiable' })
      )
      await chat.resolveUnknown(sent.submissionId)
      await until(() => chat.admissions()[0]?.state === 'terminal', 'the resolution')
      expect(model.forScenario('slow')).toHaveLength(1)
    }, 180_000)

    it('never sends again a send whose answer was lost when the owner finished it and then restarted', async () => {
      const relay = await new LossyMercuryRelay().listen()
      const relayed = new MercurySessionService({
        mercuryRoot: join(root, 'mercury'),
        acquire: async (ref) => relay.lease(await manager.acquire(ref))
      })
      try {
        const client = await relayed.client(RELAYED_REF)
        const chat = await client.chat('lost-ack', { title: 'Lost ack', cwd: workspace })
        const effectsBefore = model.forScenario('hello').length
        relay.loseAfterNextSubmit = true
        const sending = chat.submit('[[mq:hello]] Count me once.')
        // the owner admits and finishes the turn, and the client hears none of it
        await until(() => relay.lost.includes('message.complete'), 'the turn ending on the owner')
        expect(model.forScenario('hello')).toHaveLength(effectsBefore + 1)
        const firstInstance = relay.instances.at(-1)
        const owner = owners.find((entry) => entry.identity.instanceId === firstInstance)
        process.kill(owner?.pid ?? 0, 'SIGKILL')
        expect((await sending).state).toBe('unconfirmed')
        await until(
          () =>
            relay.instances.some((instance) => instance !== firstInstance) &&
            chat.status.state === 'attached',
          'reattaching to the restarted owner',
          120_000
        )
        // the owner commits the receipt before it announces the ending, so nothing is pending now
        await until(() => chat.admissions()[0]?.unconfirmed === true, 'the unconfirmed send')
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        const [admission] = chat.admissions()
        expect(admission).toMatchObject({
          state: 'submitting',
          admissionId: null,
          unconfirmed: true
        })
        expect(chat.rows().map((row) => row.body)).toContainEqual(
          expect.objectContaining({ kind: 'status', tone: 'warning' })
        )
        await expect(
          chat.retrySubmission(admission?.submissionId ?? '', '[[mq:hello]] Count me once.')
        ).rejects.toBeInstanceOf(MercuryUnconfirmedSendError)
        expect(relay.methods('prompt.submit')).toHaveLength(1)
        expect(model.forScenario('hello')).toHaveLength(effectsBefore + 1)
      } finally {
        await relayed.shutdown()
        await relay.close()
      }
    }, 240_000)

    it('settles a Bot delivery whose answer was lost from the owner’s own receipt and never sends it again', async () => {
      const relay = await new LossyMercuryRelay().listen()
      const relayed = new MercurySessionService({
        mercuryRoot: join(root, 'mercury'),
        acquire: async (ref) => relay.lease(await manager.acquire(ref))
      })
      const database = new BotDatabase(':memory:')
      try {
        const deliveries = new BotDeliveryStore(database)
        const row = dispatchingDelivery(deliveries, 'wait:lost-answer')
        const submissionId = mercurySubmissionIdFor(
          botDeliveryOperationId(row.submissionId, Date.now())
        )
        const sessions = await relayed.client(DELIVERY_REF)
        const chat = await sessions.chat('bot-delivery', { title: 'Bot delivery', cwd: workspace })
        const effectsBefore = model.forScenario('slow').length
        relay.loseAfterNextSubmit = true
        const sending = chat.submit('[[mq:slow]] Wake once.', { submissionId })
        await until(
          () => model.forScenario('slow').length === effectsBefore + 1,
          'the owner running the turn'
        )
        relay.dropConnections()
        expect((await sending).state).toBe('unconfirmed')
        const admission = await admissionOf(
          () => sessions.recordedAdmissions('bot-delivery'),
          submissionId,
          (entry) => entry.admissionId !== null,
          'the owner’s pending row after reconnecting'
        )
        // the host journal is gone; the owner's own record still proves the effect once
        const proof = botReceiptFromEvidence({
          receiver: 'mercury',
          hostRecord: false,
          submission: undefined,
          mercury: admission
        })
        expect(proof).toMatchObject({
          state: 'accepted',
          receipt: { kind: 'mercury', admissionId: admission.admissionId }
        })
        let charged = 0
        if (proof.state === 'accepted') {
          expect(deliveries.accept(row, proof.receipt, () => (charged += 1))).toBe(true)
          expect(deliveries.accept(row, proof.receipt, () => (charged += 1))).toBe(false)
        }
        expect(charged).toBe(1)
        expect((await chat.submit('[[mq:slow]] Wake once.', { submissionId })).state).toBe(
          'admitted'
        )
        expect(relay.methods('prompt.submit')).toHaveLength(1)
        model.releaseHung()
        await admissionOf(
          () => sessions.recordedAdmissions('bot-delivery'),
          submissionId,
          (entry) => entry.state === 'terminal',
          'the turn ending'
        )
        expect(model.forScenario('slow')).toHaveLength(effectsBefore + 1)
      } finally {
        database.close()
        await relayed.shutdown()
        await relay.close()
      }
    }, 240_000)

    it('sends once a Bot delivery whose process died before its submission left', async () => {
      const mercuryRoot = join(root, 'mercury')
      const paths = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(DELIVERY_REF))
      const text = '[[mq:hello]] Wake after a crash.'
      const first = new MercurySessionService({
        mercuryRoot,
        acquire: (ref) => manager.acquire(ref)
      })
      const opened = await (
        await first.client(DELIVERY_REF)
      ).chat('bot-unsent', {
        title: 'Unsent',
        cwd: workspace
      })
      await opened.flush()
      await first.shutdown()
      // the process recorded the submission, then died before it reached a socket
      const file = join(paths.root, 'quirky-sessions.json')
      const saved = JSON.parse(await readFile(file, 'utf8'))
      const submissionId = mercurySubmissionIdFor(
        botDeliveryOperationId('bdlv_ci_unsent', Date.now())
      )
      saved.sessions['bot-unsent'].admissions.push(
        newMercuryAdmission(text, Date.now(), submissionId)
      )
      await writeFile(file, JSON.stringify(saved))
      const effectsBefore = model.forScenario('hello').length
      const second = new MercurySessionService({
        mercuryRoot,
        acquire: (ref) => manager.acquire(ref)
      })
      try {
        const sessions = await second.client(DELIVERY_REF)
        const unsent = await admissionOf(
          () => sessions.recordedAdmissions('bot-unsent'),
          submissionId,
          (entry) => entry.state === 'terminal',
          'the unsent submission to settle'
        )
        expect(unsent).toMatchObject({ outcome: 'not_sent', admissionId: null })
        expect(
          botReceiptFromEvidence({
            receiver: 'mercury',
            hostRecord: false,
            submission: undefined,
            mercury: unsent
          })
        ).toEqual({ state: 'absent' })
        expect(model.forScenario('hello')).toHaveLength(effectsBefore)
        const chat = await sessions.chat('bot-unsent', { title: 'Unsent', cwd: workspace })
        expect((await chat.submit(text, { submissionId })).state).toBe('admitted')
        await admissionOf(
          () => sessions.recordedAdmissions('bot-unsent'),
          submissionId,
          (entry) => entry.state === 'terminal',
          'the resent turn'
        )
        expect(model.forScenario('hello')).toHaveLength(effectsBefore + 1)
        expect((await chat.submit(text, { submissionId })).state).toBe('admitted')
        expect(model.forScenario('hello')).toHaveLength(effectsBefore + 1)
      } finally {
        await second.shutdown()
      }
    }, 240_000)

    it('keeps tickets and the provider key out of saved state, rendered rows and diagnostics', async () => {
      const chat = await (await client()).chat('hello', { title: 'Hello', cwd: workspace })
      await chat.flush()
      const paths = mercuryProfilePaths(join(root, 'mercury'), mercuryProfileKey(REF))
      const saved = await readFile(join(paths.root, 'quirky-sessions.json'), 'utf8')
      const rendered = JSON.stringify(chat.rows())
      const logs = diagnostics.join('\n')
      expect(tickets.length).toBeGreaterThan(0)
      for (const secret of [...tickets, API_KEY]) {
        expect(saved).not.toContain(secret)
        expect(rendered).not.toContain(secret)
        expect(logs).not.toContain(secret)
      }
    }, 60_000)
  }
)
