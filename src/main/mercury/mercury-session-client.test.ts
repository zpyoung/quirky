import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeMercuryNativeGateway } from './__fixtures__/fake-mercury-native-gateway'
import type { FakeLease } from './__fixtures__/fake-mercury-lease'
import { MercuryChatUnavailableError } from './mercury-chat-contract'
import type { MercuryChatUpdate } from './mercury-chat-projection'
import { MercuryUnconfirmedSendError } from './mercury-chat-submissions'
import type { MercuryPolicyGrant } from './mercury-execution-policy'
import {
  exactLoopbackSocket,
  MercuryNativeConnection,
  MercuryProtocolError
} from './mercury-native-connection'
import { mercuryProfileKey, mercuryProfilePaths } from './mercury-profile-store'
import { MercurySessionClient, type MercurySessionClientDeps } from './mercury-session-client'
import { MercurySessionService } from './mercury-session-service'
import { MercuryStalePromptError } from './mercury-session-chat'
import {
  countUnsettledAdmissions,
  MercurySessionStore,
  MercurySessionStoreUnreadableError,
  newMercuryAdmission,
  type MercuryStoredAdmission,
  type MercuryStoredSession
} from './mercury-session-store'

const REF = { executionHostId: 'local', quirkyProfileId: 'p1', role: 'avatar' } as const
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

type Rig = {
  fake: FakeMercuryNativeGateway
  client: MercurySessionClient
  store: MercurySessionStore
  leases: FakeLease[]
  root: string
}

async function rig(
  prepare?: (fake: FakeMercuryNativeGateway) => void,
  grant?: MercuryPolicyGrant,
  chatInUse?: MercurySessionClientDeps['chatInUse']
): Promise<Rig> {
  const fake = await new FakeMercuryNativeGateway().listen()
  prepare?.(fake)
  const root = await mkdtemp(join(tmpdir(), 'mercury-sessions-'))
  const store = new MercurySessionStore(root)
  const leases: FakeLease[] = []
  const client = new MercurySessionClient({
    ref: REF,
    store,
    ...(grant ? { grant } : {}),
    ...(chatInUse ? { chatInUse } : {}),
    acquire: async () => {
      const lease = fake.lease()
      leases.push(lease)
      return lease
    },
    connect: (lease) =>
      MercuryNativeConnection.open(lease, { requestTimeoutMs: 400, heartbeatIntervalMs: 60_000 }),
    reconnectDelaysMs: [10, 20, 40, 80, 160, 320, 640]
  })
  cleanups.push(async () => {
    await client.shutdown()
    await fake.close()
    await storeQuiet(store)
    await rm(root, { recursive: true, force: true })
  })
  return { fake, client, store, leases, root }
}

/** Waits until no store write is queued or in flight, so removing its folder can't race a temp file. */
async function storeQuiet(store: MercurySessionStore): Promise<void> {
  let tail: Promise<void>
  do {
    tail = store.settled()
    await tail
    // a chat's save chain hands its next write to the store only after the previous one lands
    await new Promise((resolve) => setTimeout(resolve, 20))
  } while (tail !== store.settled())
}

async function until(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function watch(updates: MercuryChatUpdate[]): (batch: MercuryChatUpdate[]) => void {
  return (batch) => updates.push(...batch)
}

function endings(updates: MercuryChatUpdate[]): MercuryChatUpdate[] {
  return updates.filter((update) => update.kind === 'turn-ended')
}

/** The owner restarts, and the supervisor retires the leases on the owner that died. */
async function restartOwner(r: Rig): Promise<void> {
  r.fake.restart()
  for (const lease of r.leases) {
    lease.retire({ reason: 'crashed' })
  }
}

describe('qualifying the owner before any content', () => {
  it.each([
    [
      'an owner without the execution policy',
      (fake: FakeMercuryNativeGateway) => {
        fake.describeOverride = (described) => ({
          ...described,
          capabilities: ['session-authority-v1', 'event-replay-v1', 'session-recovery-v1']
        })
      },
      'unsupported-host'
    ],
    [
      'an owner whose own description claims replay its negotiated runtime left out',
      (fake: FakeMercuryNativeGateway) => {
        fake.negotiatedOverride = (runtime) => ({
          ...runtime,
          capabilities: runtime.capabilities.filter((name) => name !== 'event-replay-v1')
        })
      },
      'unsupported-host'
    ],
    [
      'an owner whose policy is optional',
      (fake: FakeMercuryNativeGateway) => {
        fake.describeOverride = (described) => ({
          ...described,
          authorization: {
            contract: 'execution-policy-v1',
            supported_versions: [1],
            required: false,
            methods: ['session.policy.bind', 'session.policy.get', 'session.policy.revoke']
          }
        })
      },
      'unsupported-host'
    ],
    [
      'an older owner missing a recovery method',
      (fake: FakeMercuryNativeGateway) => {
        fake.discoverOverride = (methods) =>
          methods.filter((method) => method !== 'prompt.resolve_unknown')
      },
      'unsupported-host'
    ],
    [
      'an owner announcing another profile',
      (fake: FakeMercuryNativeGateway) => {
        fake.readyOverride = (ready) => ({ ...ready, profile_id: '/someone/else' })
      },
      'identity'
    ],
    [
      'an owner describing another generation',
      (fake: FakeMercuryNativeGateway) => {
        fake.describeOverride = (described) => ({ ...described, authority_epoch: 99 })
      },
      'identity'
    ]
  ])('refuses %s and sends it nothing', async (_name, prepare, failure) => {
    const r = await rig(prepare)
    const refused = await r.client
      .chat('chat-1', { title: 'Avatar', cwd: null })
      .catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(MercuryProtocolError)
    expect(refused).toMatchObject({ failure })
    const sent = r.fake.requests.map((request) => request.method)
    expect(sent.every((method) => method === 'runtime.describe' || method === 'rpc.discover')).toBe(
      true
    )
    expect(r.leases.every((lease) => lease.released)).toBe(true)
  })

  it('accepts only the exact loopback owner socket', () => {
    expect(exactLoopbackSocket('ws://127.0.0.1:4100/api/ws')).toBe('ws://127.0.0.1:4100/api/ws')
    for (const url of [
      'ws://localhost:4100/api/ws',
      'wss://127.0.0.1:4100/api/ws',
      'ws://127.0.0.1:4100/api/ws?ticket=x',
      'ws://user@127.0.0.1:4100/api/ws',
      'ws://127.0.0.1:4100/api/other',
      'ws://10.0.0.2:4100/api/ws'
    ]) {
      expect(() => exactLoopbackSocket(url)).toThrow(MercuryProtocolError)
    }
  })
})

describe('sessions, submissions and receipts', () => {
  it('creates once under a stable request id, binds on the same socket, and settles one turn', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const updates: MercuryChatUpdate[] = []
    chat.subscribe(watch(updates))
    const session = r.fake.onlySession()
    const bind = r.fake.methods('session.policy.bind')[0]
    expect(bind?.params.policy).toMatchObject({
      version: 1,
      profile: r.fake.profileId,
      session: session.id,
      gateway_generation: 1,
      tools: []
    })
    const sent = await chat.submit('Say hello.')
    expect(sent.state).toBe('admitted')
    const submit = r.fake.methods('prompt.submit')[0]
    expect(submit?.connection).toBe(bind?.connection)
    expect(session.binding).toMatchObject({ connection: bind?.connection, state: 'active' })
    const [admission] = session.admissions
    if (!admission) {
      throw new Error('the fake admitted nothing')
    }
    expect(r.leases[0]?.holds.size).toBe(1)
    r.fake.complete(session.id, admission, 'Hello.')
    await until(() => endings(updates).length === 1, 'the terminal result')
    expect(chat.admissions()[0]).toMatchObject({ state: 'terminal', outcome: 'success' })
    await until(() => r.leases[0]?.holds.size === 0, 'the hold to release')
    const again = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    expect(again).toBe(chat)
    expect(r.fake.methods('session.create')).toHaveLength(1)
  })

  it('reuses the create request id when the first answer was lost', async () => {
    const r = await rig((fake) => fake.withhold.add('session.create'))
    await expect(r.client.chat('chat-1', { title: 'Avatar', cwd: null })).rejects.toThrow()
    await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const creates = r.fake.methods('session.create')
    expect(creates).toHaveLength(2)
    expect(creates[0]?.params.request_id).toBe(creates[1]?.params.request_id)
    expect(r.fake.sessionIds()).toHaveLength(1)
  })

  it('records a send before it leaves and adopts its admission from the replayed stream after a lost answer', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    r.fake.withhold.add('prompt.submit')
    r.fake.muted = true
    const sent = await chat.submit('Write the file once.')
    r.fake.muted = false
    expect(sent.state).toBe('unconfirmed')
    const saved = JSON.parse(await readFile(r.store.path, 'utf8'))
    const record = saved.sessions['chat-1'].admissions[0]
    expect(record).toMatchObject({
      submissionId: sent.submissionId,
      state: 'submitting',
      admissionId: null
    })
    expect(JSON.stringify(saved)).not.toContain('Write the file once.')
    r.fake.disconnectAll()
    await until(() => chat.admissions()[0]?.admissionId !== null, 'reconciliation')
    const session = r.fake.onlySession()
    expect(session.admissions).toHaveLength(1)
    expect(chat.admissions()[0]?.admissionId).toBe(session.admissions[0]?.admissionId)
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
  })

  it('never sends again a send whose answer was lost when the owner finished it and then restarted', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const updates: MercuryChatUpdate[] = []
    chat.subscribe(watch(updates))
    const effects: string[] = []
    r.fake.onSubmit = ({ session, admission }) => {
      effects.push(admission.text)
      r.fake.complete(session, admission, 'Appended.')
    }
    // the owner admits and finishes the send, and the client hears none of it
    r.fake.withhold.add('prompt.submit')
    r.fake.muted = true
    const sending = chat.submit('Append one line to the ledger.')
    await until(() => effects.length === 1, 'the external effect')
    r.fake.muted = false
    await restartOwner(r)
    expect((await sending).state).toBe('unconfirmed')
    const sentOn = r.fake.methods('prompt.submit')[0]?.connection
    // the resumed snapshot on the restarted owner has nothing pending for it
    await until(
      () =>
        r.fake.methods('session.resume').some((resume) => resume.connection !== sentOn) &&
        chat.status.state === 'attached',
      'the resume on the restarted owner'
    )
    const [admission] = chat.admissions()
    expect(admission).toMatchObject({ state: 'submitting', admissionId: null, unconfirmed: true })
    expect(r.fake.onlySession().admissions).toHaveLength(1)
    expect(chat.rows()).toContainEqual(
      expect.objectContaining({
        itemId: `mercury:submission:${admission?.submissionId}`,
        body: expect.objectContaining({ kind: 'status', tone: 'warning' })
      })
    )
    expect(endings(updates)).toEqual([])
    await expect(
      chat.retrySubmission(admission?.submissionId ?? '', 'Append one line to the ledger.')
    ).rejects.toBeInstanceOf(MercuryUnconfirmedSendError)
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(effects).toHaveLength(1)
    await until(() => r.leases.at(-1)?.holds.size === 0, 'the owner let go')
    // nothing can settle it any more, so it can't hold up a reset or a connection change
    expect(await countUnsettledAdmissions(r.root)).toBe(0)
  })

  it('never resends on silence, and adopts an admission the owner makes long after the send', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    // the submit is held in transit past the client's timeout, then reaches the owner
    r.fake.delay.add('prompt.submit')
    const sent = await chat.submit('Say hello once.')
    expect(sent.state).toBe('unconfirmed')
    expect(chat.admissions()[0]).toMatchObject({ unconfirmed: true, admissionId: null })
    // the same owner, a continuous resume, and no admission anywhere in it: still not a proof
    await expect(chat.retrySubmission(sent.submissionId, 'Say hello once.')).rejects.toBeInstanceOf(
      MercuryUnconfirmedSendError
    )
    expect(r.fake.methods('session.resume').length).toBeGreaterThan(1)
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(r.fake.sessionIds().flatMap((id) => r.fake.session(id).admissions)).toEqual([])
    expect(await countUnsettledAdmissions(r.root)).toBe(1)
    r.fake.releaseDelayed()
    await until(() => (chat.admissions()[0]?.admissionId ?? null) !== null, 'the late admission')
    const session = r.fake.onlySession()
    expect(session.admissions).toHaveLength(1)
    expect(chat.admissions()[0]).toMatchObject({
      admissionId: session.admissions[0]?.admissionId,
      unconfirmed: false
    })
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(chat.rows()).toContainEqual(
      expect.objectContaining({
        itemId: `mercury:submission:${sent.submissionId}`,
        body: expect.objectContaining({ kind: 'status', tone: 'info' })
      })
    )
  })

  it('keeps a send unconfirmed, not rejected, when the owner answers with an internal error', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    r.fake.failAfterEffect.add('prompt.submit')
    r.fake.muted = true
    const sent = await chat.submit('Write the file once.')
    r.fake.muted = false
    expect(sent.state).toBe('unconfirmed')
    expect(chat.admissions()[0]).toMatchObject({ state: 'submitting', unconfirmed: true })
    r.fake.disconnectAll()
    await until(() => (chat.admissions()[0]?.admissionId ?? null) !== null, 'the admission')
    expect(chat.admissions()[0]).toMatchObject({
      state: 'started',
      admissionId: r.fake.onlySession().admissions[0]?.admissionId
    })
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
  })

  it('settles a send the owner refused before admitting it as rejected', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    r.fake.onlySession().binding = null
    const sent = await chat.submit('Run without a policy.')
    expect(sent).toMatchObject({ state: 'rejected', reason: 'policy_required' })
    expect(chat.admissions()[0]).toMatchObject({ state: 'terminal', unconfirmed: false })
    expect(r.fake.onlySession().admissions).toEqual([])
  })

  it('answers a repeated submission id from its record, and sends it again only after a refusal before admission', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Bot', cwd: null })
    const session = r.fake.onlySession()
    const binding = session.binding
    session.binding = null
    const id = 'quirky-submit-delivery-1'
    expect(await chat.submit('Wake once.', { submissionId: id })).toMatchObject({
      state: 'rejected'
    })
    session.binding = binding
    expect((await chat.submit('Wake once.', { submissionId: id })).state).toBe('admitted')
    expect(await chat.submit('Wake once.', { submissionId: id })).toMatchObject({
      state: 'admitted',
      submissionId: id
    })
    expect(r.fake.methods('prompt.submit').map(({ params }) => params.submission_id)).toEqual([
      id,
      id
    ])
    await expect(chat.submit('A different wake.', { submissionId: id })).rejects.toThrow(
      'already names a different message'
    )
    expect(session.admissions).toHaveLength(1)
    expect(chat.admissions().filter((entry) => entry.submissionId === id)).toHaveLength(1)
    expect(await r.client.recordedAdmissions('chat-1')).toEqual(chat.admissions())
  })

  it('never sends again a named submission whose answer was lost', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Bot', cwd: null })
    r.fake.withhold.add('prompt.submit')
    r.fake.muted = true
    const id = 'quirky-submit-delivery-2'
    expect((await chat.submit('Wake once.', { submissionId: id })).state).toBe('unconfirmed')
    expect((await chat.submit('Wake once.', { submissionId: id })).state).toBe('unconfirmed')
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
  })

  it('never calls Mercury’s own scheduler, so Quirky stays the only one', async () => {
    const r = await rig()
    const connection = await MercuryNativeConnection.open(r.fake.lease(), {
      requestTimeoutMs: 400,
      heartbeatIntervalMs: 60_000
    })
    for (const method of ['cron.manage', 'cron.trigger', 'cron.chat']) {
      await expect(connection.request(method, {})).rejects.toMatchObject({
        reason: 'scheduler_owned_by_quirky'
      })
    }
    expect(r.fake.requests.filter(({ method }) => method.startsWith('cron'))).toEqual([])
    connection.close('test')
  })

  it('leaves an owner restart mid-turn unknown, never resubmits, and settles only on an explicit resolve', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const updates: MercuryChatUpdate[] = []
    chat.subscribe(watch(updates))
    const sent = await chat.submit('Run the migration.')
    await restartOwner(r)
    await until(() => chat.admissions()[0]?.state === 'unknown', 'the unknown outcome')
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(r.fake.onlySession().admissions).toHaveLength(1)
    expect(endings(updates)).toEqual([])
    const rows = chat.rows().map((row) => row.body)
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'turn', state: 'unverifiable' }))
    const rebinds = r.fake.methods('session.policy.bind')
    expect(rebinds.at(-1)?.params.policy).toMatchObject({ gateway_generation: 2 })
    const holder = r.leases.at(-1)
    expect(holder?.holds.size).toBe(1)
    await chat.resolveUnknown(sent.submissionId)
    expect(r.fake.methods('prompt.resolve_unknown')[0]?.params).toMatchObject({
      execution_generation: 1
    })
    await until(() => endings(updates).length === 1, 'the resolved ending')
    expect(chat.admissions()[0]).toMatchObject({ state: 'terminal' })
  })

  it('settles an unknown turn the owner forgot from its own record, so the profile can be reset', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const sent = await chat.submit('Run the migration.')
    r.fake.onlySession().admissions.splice(0)
    await restartOwner(r)
    await until(() => chat.admissions()[0]?.state === 'unknown', 'the unknown outcome')
    await chat.flush()
    expect(await countUnsettledAdmissions(r.root)).toBe(1)
    await chat.resolveUnknown(sent.submissionId)
    expect(r.fake.methods('prompt.resolve_unknown')).toHaveLength(0)
    expect(await countUnsettledAdmissions(r.root)).toBe(0)
  })

  it('reattaches from the saved cursor in a fresh process and renders one terminal result', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('Say hello.')
    const session = r.fake.onlySession()
    const [admission] = session.admissions
    if (!admission) {
      throw new Error('the fake admitted nothing')
    }
    await r.client.shutdown()
    r.fake.complete(session.id, admission, 'Hello.')
    const next = new MercurySessionClient({
      ref: REF,
      store: new MercurySessionStore(r.root),
      acquire: async () => r.fake.lease(),
      connect: (lease) => MercuryNativeConnection.open(lease, { requestTimeoutMs: 400 })
    })
    cleanups.push(() => next.shutdown())
    await next.resumeRecorded()
    const resumed = await next.chat('chat-1', { title: 'Avatar', cwd: null })
    await until(() => resumed.admissions()[0]?.state === 'terminal', 'the receipt')
    const turns = resumed.rows().filter((row) => row.body.kind === 'turn')
    expect(turns).toHaveLength(1)
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(r.fake.methods('session.create')).toHaveLength(1)
  })
})

describe('prompt refresh after an owner change', () => {
  // a resumed session keeps the tool owners its prompt froze, and a new owner names the bridge anew
  const BRIDGED: MercuryPolicyGrant = {
    policyId: 'quirky-avatar',
    revision: 1,
    actor: 'quirky-host',
    role: 'avatar',
    tools: [
      {
        name: 'quirky_bot_get',
        source: 'mcp:profile',
        schemaDigest: `sha256:${'a'.repeat(64)}`,
        // the fake owner's inventory offers no tools, so this grant must not be required
        required: false
      }
    ]
  }
  const finishing = (fake: FakeMercuryNativeGateway) => {
    fake.onSubmit = ({ session, admission }) => fake.complete(session, admission, 'Done.')
  }

  it('refreshes a recorded session with MCP tools once on a restarted owner before new work, and never on the same one', async () => {
    const r = await rig(finishing, BRIDGED)
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('First.')
    await until(() => chat.admissions()[0]?.state === 'terminal', 'the first turn')
    // a session this process made on this owner already froze this owner's bridge
    expect(r.fake.onlySession().contextRefreshes).toBe(0)

    await restartOwner(r)
    await chat.submit('Second.')
    expect(r.fake.onlySession().contextRefreshes).toBe(1)
    const methods = r.fake.requests.map((request) => request.method)
    expect(methods.lastIndexOf('session.context.refresh')).toBeLessThan(
      methods.lastIndexOf('prompt.submit')
    )
    await until(() => chat.admissions()[1]?.state === 'terminal', 'the second turn')
    await chat.submit('Third.')
    expect(r.fake.onlySession().contextRefreshes).toBe(1)
  })

  it('never refreshes a session bound no MCP tools', async () => {
    const r = await rig(finishing)
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('First.')
    await until(() => chat.admissions()[0]?.state === 'terminal', 'the first turn')
    await restartOwner(r)
    await chat.submit('Second.')
    expect(r.fake.methods('session.context.refresh')).toHaveLength(0)
  })

  it('answers a repeated submission from its record after a restart, before any refresh', async () => {
    const r = await rig(finishing, BRIDGED)
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const first = await chat.submit('First.', { submissionId: 'quirky-submit-once' })
    await until(() => chat.admissions()[0]?.state === 'terminal', 'the first turn')
    r.fake.discoverOverride = (methods) =>
      methods.filter((method) => method !== 'session.context.refresh')
    await restartOwner(r)
    const again = await chat.submit('First.', { submissionId: 'quirky-submit-once' })
    expect(again).toMatchObject({ state: 'admitted', submissionId: first.submissionId })
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(r.fake.methods('session.context.refresh')).toHaveLength(0)
  })

  it('refuses new work on a restarted owner that cannot refresh, rather than sending it without its tools', async () => {
    const r = await rig(finishing, BRIDGED)
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('First.')
    await until(() => chat.admissions()[0]?.state === 'terminal', 'the first turn')
    r.fake.discoverOverride = (methods) =>
      methods.filter((method) => method !== 'session.context.refresh')
    await restartOwner(r)
    await expect(chat.submit('Second.')).rejects.toBeInstanceOf(MercuryChatUnavailableError)
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
    expect(chat.admissions()).toHaveLength(1)
  })
})

describe('the event stream', () => {
  it('ignores duplicated frames and recovers a missing one by resuming', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const updates: MercuryChatUpdate[] = []
    chat.subscribe(watch(updates))
    await chat.submit('Say hello.')
    const session = r.fake.onlySession()
    const [admission] = session.admissions
    if (!admission) {
      throw new Error('the fake admitted nothing')
    }
    const first = r.fake.emit(
      session.id,
      'message.delta',
      { text: 'Hel', segment: 0, offset: 0 },
      admission
    )
    r.fake.redeliver(session.id, first)
    r.fake.emitDropped(
      session.id,
      'message.delta',
      { text: 'lo', segment: 0, offset: 3 },
      admission
    )
    r.fake.complete(session.id, admission, 'Hello')
    await until(() => endings(updates).length === 1, 'the terminal result')
    expect(updates.some((update) => update.kind === 'resync')).toBe(true)
    expect(r.fake.methods('session.resume').length).toBeGreaterThan(1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(endings(updates)).toHaveLength(1)
    const message = chat.rows().find((row) => row.itemId.endsWith(':message:0'))
    expect(message?.body).toMatchObject({
      blocks: [{ type: 'text', text: 'Hello' }],
      state: 'completed'
    })
  })

  it('rebinds the policy on a new connection before anything else is sent on it', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('Keep running.')
    const firstConnection = r.fake.methods('prompt.submit')[0]?.connection
    r.fake.disconnectAll()
    await until(
      () =>
        r.fake.requests.some(
          (request) =>
            request.method === 'session.policy.bind' && request.connection !== firstConnection
        ),
      'the rebind'
    )
    const later = r.fake.requests.filter((request) => request.connection !== firstConnection)
    const sessionCalls = later
      .map((request) => request.method)
      .filter((method) => !['runtime.describe', 'rpc.discover', 'gateway.ping'].includes(method))
    expect(sessionCalls.slice(0, 2)).toEqual(['session.resume', 'session.policy.bind'])
    expect(r.fake.onlySession().binding?.state).toBe('active')
  })
})

describe('policy revisions', () => {
  function grant(revision: number): MercuryPolicyGrant {
    return { policyId: 'quirky-avatar', revision, actor: 'quirky-host', role: 'avatar', tools: [] }
  }

  async function serviceRig() {
    const fake = await new FakeMercuryNativeGateway().listen()
    const mercuryRoot = await mkdtemp(join(tmpdir(), 'mercury-revisions-'))
    const service = new MercurySessionService({
      mercuryRoot,
      acquire: async () => fake.lease(),
      connect: (lease) =>
        MercuryNativeConnection.open(lease, { requestTimeoutMs: 400, heartbeatIntervalMs: 60_000 })
    })
    cleanups.push(async () => {
      await service.shutdown()
      await fake.close()
      await rm(mercuryRoot, { recursive: true, force: true })
    })
    return { fake, mercuryRoot, service }
  }

  it('fences the client a newer revision replaces before the new one binds, and refuses older ones', async () => {
    const { fake, service } = await serviceRig()
    const first = await service.client(REF, grant(1))
    const stale = await first.chat('chat-1', { title: 'Avatar', cwd: null })
    expect(await service.client(REF)).toBe(first)
    const next = await service.client(REF, grant(2))
    expect(next).not.toBe(first)
    await expect(stale.submit('Run under the old grant.')).rejects.toBeInstanceOf(
      MercuryChatUnavailableError
    )
    const current = await next.chat('chat-1', { title: 'Avatar', cwd: null })
    expect(current.sessionId).toBe(stale.sessionId)
    await current.submit('Run under the new grant.')
    const submits = fake.methods('prompt.submit')
    expect(submits).toHaveLength(1)
    const binds = fake.methods('session.policy.bind')
    const latest = binds.at(-1)
    expect(latest?.params.policy).toMatchObject({ revision: 2 })
    expect(submits[0]?.connection).toBe(latest?.connection)
    expect(binds.filter((bind) => bind.connection === latest?.connection)).toHaveLength(1)
    await expect(service.client(REF, grant(1))).rejects.toThrow(/higher revision/)
    await expect(
      service.client(REF, {
        ...grant(2),
        tools: [{ name: 'terminal', source: 'builtin', required: false }]
      })
    ).rejects.toThrow(/higher revision/)
  })

  it('neither resends nor stays held by a send its profile was stopped under', async () => {
    const { fake, mercuryRoot, service } = await serviceRig()
    const open = async () =>
      (await service.client(REF)).chat('chat-1', { title: 'Avatar', cwd: null })
    const stopped = await open()
    fake.delay.add('prompt.submit')
    const cut = stopped.submit('Say hello once.')
    await until(() => fake.methods('prompt.submit').length === 1, 'the send')
    await service.close(REF, 'profile-stopped')
    expect((await cut).state).toBe('unconfirmed')
    fake.restart()

    const next = await open()
    expect([stopped.isFenced, next.isFenced]).toEqual([true, false])
    expect(next.admissions()).toMatchObject([{ state: 'submitting', unconfirmed: true }])
    const { root } = mercuryProfilePaths(mercuryRoot, mercuryProfileKey(REF))
    expect(await countUnsettledAdmissions(root)).toBe(0)
    expect((await next.submit('Carry on.')).state).toBe('admitted')
    expect(fake.methods('prompt.submit').map(({ params }) => params.text)).toEqual([
      'Say hello once.',
      'Carry on.'
    ])
  })
})

describe('approvals, cancellation and viewers', () => {
  it('answers an approval at its own prompt id and generation', async () => {
    const r = await rig((fake) => {
      fake.onSubmit = ({ session, admission }) => void fake.openApproval(session, admission)
    })
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('Run it.')
    await until(() => chat.openPrompts().length === 1, 'the approval')
    const [prompt] = chat.openPrompts()
    await chat.respondToApproval(prompt?.promptId ?? '', 'once')
    expect(r.fake.methods('approval.respond')[0]?.params).toMatchObject({
      prompt_id: prompt?.promptId,
      execution_generation: 1,
      choice: 'once'
    })
    await until(() => chat.openPrompts().length === 0, 'the settlement')
  })

  it('refuses a stale approval locally after an owner restart, and one the owner no longer holds', async () => {
    const r = await rig((fake) => {
      fake.onSubmit = ({ session, admission }) => void fake.openApproval(session, admission)
    })
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('Run it.')
    await until(() => chat.openPrompts().length === 1, 'the approval')
    const [prompt] = chat.openPrompts()
    r.fake.onlySession().prompts.clear()
    await expect(chat.respondToApproval(prompt?.promptId ?? '', 'once')).rejects.toBeInstanceOf(
      MercuryStalePromptError
    )
    await chat.submit('Run it again.', { queue: true })
    await until(() => r.fake.onlySession().admissions.length === 2, 'the second send')
    await restartOwner(r)
    await until(() => chat.admissions()[0]?.state === 'unknown', 'reattach')
    const before = r.fake.methods('approval.respond').length
    await expect(chat.respondToApproval(prompt?.promptId ?? '', 'deny')).rejects.toBeInstanceOf(
      MercuryStalePromptError
    )
    expect(r.fake.methods('approval.respond')).toHaveLength(before)
  })

  it('withdraws a queued send and interrupts a running one at its own generation', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    const updates: MercuryChatUpdate[] = []
    chat.subscribe(watch(updates))
    const running = await chat.submit('First.')
    const queued = await chat.submit('Second.')
    expect(r.fake.methods('prompt.submit')[1]?.params.queued).toBe(true)
    await chat.cancel(queued.submissionId)
    expect(r.fake.methods('prompt.cancel')).toHaveLength(1)
    expect(chat.admissions()[1]).toMatchObject({ state: 'terminal', outcome: 'cancelled' })
    await chat.cancel(running.submissionId)
    expect(r.fake.methods('session.interrupt')[0]?.params).toMatchObject({
      execution_generation: 1
    })
    await until(() => endings(updates).length === 2, 'both endings')
    expect(endings(updates)).toContainEqual(
      expect.objectContaining({ state: 'interrupted', outcome: 'cancellation' })
    )
  })

  it('detaches a viewer without telling the owner anything', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('Keep going.')
    const leave = chat.subscribe(() => {})
    const sent = r.fake.requests.length
    leave()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(r.fake.requests.slice(sent).map((request) => request.method)).toEqual([])
    expect(r.fake.onlySession().admissions[0]?.status).toBe('started')
  })
})

describe('a profile whose session record is full', () => {
  function recorded(
    key: string,
    admissions: MercuryStoredAdmission[] = []
  ): [string, MercuryStoredSession] {
    return [
      key,
      {
        createRequestId: `create-${key}`,
        title: key,
        cwd: null,
        sessionId: `owner-${key}`,
        cursor: null,
        admissions,
        prompts: []
      }
    ]
  }

  async function record(r: Rig, sessions: [string, MercuryStoredSession][]): Promise<void> {
    const file = { version: 1, sessions: Object.fromEntries(sessions) }
    await writeFile(r.store.path, JSON.stringify(file), { mode: 0o600 })
  }

  it('starts a new chat in place of the oldest finished one, keeping chats in use and unproven work', async () => {
    const r = await rig(undefined, undefined, (key) => key === 'home' || key === 'next')
    const finished = Array.from({ length: 254 }, (_, index) => `finished-${index}`)
    const admission = newMercuryAdmission('Run the migration.', 1)
    await record(r, [
      recorded('home'),
      recorded('unproven', [{ ...admission, admissionId: 'admission-1', state: 'unknown' }]),
      ...finished.map((key) =>
        recorded(key, [{ ...admission, admissionId: 'admission-2', state: 'terminal' }])
      )
    ])

    const chat = await r.client.chat('next', { title: 'Scheduled', cwd: null })

    expect(chat.sessionId).toBe(r.fake.onlySession().id)
    const reread = await new MercurySessionStore(r.root).sessions()
    expect(reread.map(([key]) => key)).toEqual(['home', 'unproven', ...finished.slice(1), 'next'])
  })

  it('refuses while nothing can go, then lets a finished chat go without it saving again', async () => {
    const r = await rig(undefined, undefined, (key) => key !== 'tidy-up')
    await record(
      r,
      Array.from({ length: 255 }, (_, index) => recorded(`used-${index}`))
    )
    const tidyUp = await r.client.chat('tidy-up', { title: 'Tidy-up', cwd: null })
    await tidyUp.submit('Tidy up.')
    await expect(r.client.chat('next', { title: 'Scheduled', cwd: null })).rejects.toThrow(
      /as many sessions as Quirky tracks/
    )

    const session = r.fake.onlySession()
    const [admission] = session.admissions
    if (!admission) {
      throw new Error('the fake admitted nothing')
    }
    r.fake.complete(session.id, admission, 'Tidied.')
    await until(() => tidyUp.admissions()[0]?.state === 'terminal', 'the tidy-up to end')
    await tidyUp.flush()
    const next = await r.client.chat('next', { title: 'Scheduled', cwd: null })

    expect((await next.submit('Wake.')).state).toBe('admitted')
    await expect(tidyUp.submit('More.')).rejects.toBeInstanceOf(MercuryChatUnavailableError)
    await tidyUp.flush()
    expect(await r.store.session('tidy-up')).toBeNull()
  })

  it.each([
    ['its owner still holds', false],
    ['its owner forgot', true]
  ])('keeps a chat whose lost turn %s until that turn is settled', async (_name, forgotten) => {
    const r = await rig(undefined, undefined, (key) => key !== 'lost')
    await record(
      r,
      Array.from({ length: 255 }, (_, index) => recorded(`used-${index}`))
    )
    const lost = await r.client.chat('lost', { title: 'Scheduled', cwd: null })
    const sent = await lost.submit('Run the migration.')
    if (forgotten) {
      r.fake.onlySession().admissions.splice(0)
    }
    await restartOwner(r)
    await until(() => lost.admissions()[0]?.state === 'unknown', 'the unknown outcome')
    await lost.flush()
    await expect(r.client.chat('next', { title: 'Scheduled', cwd: null })).rejects.toThrow(
      /as many sessions as Quirky tracks/
    )
    expect(await r.client.recordedAdmissions('lost')).toMatchObject([{ state: 'unknown' }])

    await lost.resolveUnknown(sent.submissionId)
    await r.client.chat('next', { title: 'Scheduled', cwd: null })

    expect(await r.store.session('lost')).toBeNull()
    expect(await r.client.recordedAdmissions('lost')).toEqual([])
  })

  it('keeps a chat whose send was never answered only until a later owner holds nothing for it', async () => {
    const r = await rig(undefined, undefined, (key) => key !== 'lost')
    await record(
      r,
      Array.from({ length: 255 }, (_, index) => recorded(`used-${index}`))
    )
    const lost = await r.client.chat('lost', { title: 'Scheduled', cwd: null })
    r.fake.onSubmit = ({ session, admission }) => r.fake.complete(session, admission, 'Done.')
    r.fake.withhold.add('prompt.submit')
    r.fake.muted = true
    expect((await lost.submit('Run the migration.')).state).toBe('unconfirmed')
    r.fake.muted = false
    await expect(r.client.chat('next', { title: 'Scheduled', cwd: null })).rejects.toThrow(
      /as many sessions as Quirky tracks/
    )

    await restartOwner(r)
    await until(() => lost.admissions()[0]?.authorityEpoch !== null, 'the later owner to answer')
    await lost.flush()
    await r.client.chat('next', { title: 'Scheduled', cwd: null })

    expect(await r.store.session('lost')).toBeNull()
    expect(r.fake.methods('prompt.submit')).toHaveLength(1)
  })
})

describe('private state', () => {
  it('keeps every ticket out of the saved record and the rendered rows', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Avatar', cwd: null })
    await chat.submit('Say hello.')
    r.fake.disconnectAll()
    await until(() => r.fake.issuedTickets.length >= 2, 'the reconnect')
    await chat.flush()
    const saved = await readFile(r.store.path, 'utf8')
    const rendered = JSON.stringify(chat.rows())
    expect(r.fake.issuedTickets.length).toBeGreaterThan(0)
    for (const ticket of r.fake.issuedTickets) {
      expect(saved).not.toContain(ticket)
      expect(rendered).not.toContain(ticket)
    }
  })

  it('refuses to open sessions over a record it cannot read, and leaves the record alone', async () => {
    const r = await rig()
    await writeFile(r.store.path, '{"version":1,"sessions":', { mode: 0o600 })
    await expect(r.client.chat('chat-1', { title: 'Avatar', cwd: null })).rejects.toBeInstanceOf(
      MercurySessionStoreUnreadableError
    )
    expect(await readFile(r.store.path, 'utf8')).toBe('{"version":1,"sessions":')
  })
})
