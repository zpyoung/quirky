import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeMercuryNativeGateway } from './__fixtures__/fake-mercury-native-gateway'
import { isJson } from './__fixtures__/fake-mercury-wire'
import type { MercuryChatBinder } from './mercury-chat-contract'
import { emptyMercuryPolicyGrant, type MercuryToolGrant } from './mercury-execution-policy'
import { MercuryNativeConnection } from './mercury-native-connection'
import { MercurySessionClient } from './mercury-session-client'
import { MercurySessionService } from './mercury-session-service'
import { MercurySessionStore } from './mercury-session-store'

const REF = { executionHostId: 'local', quirkyProfileId: 'p1', role: 'bot', botId: 'lead' } as const
// the fake owner reports no tool inventory, so the grant is optional here; the order is the point
const DELEGATION: MercuryToolGrant = {
  name: 'delegate_task',
  source: 'delegation',
  required: false
}
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

type Rig = {
  fake: FakeMercuryNativeGateway
  client: MercurySessionClient
  grants: { tools: MercuryToolGrant[] }
  binds: { planned: number; held: Promise<void> | null }
  /** Each tool-bridge revoke, with how many owner revokes had gone out before it. */
  toolRevokes: string[]
}

async function rig(options: { binder?: boolean } = {}): Promise<Rig> {
  const fake = await new FakeMercuryNativeGateway().listen()
  const root = await mkdtemp(join(tmpdir(), 'mercury-grant-fence-'))
  const grants = { tools: [DELEGATION] }
  const binds: Rig['binds'] = { planned: 0, held: null }
  const toolRevokes: string[] = []
  // grants are read when the bind is planned, so a held bind lands with what it read then; each
  // plan takes the next revision, as the host's tool binder does
  const binder: MercuryChatBinder = async () => {
    const tools = [...grants.tools]
    binds.planned += 1
    const revision = binds.planned
    await binds.held
    return { grant: { ...emptyMercuryPolicyGrant('bot'), revision, tools }, settle: () => {} }
  }
  const client = new MercurySessionClient({
    ref: REF,
    store: new MercurySessionStore(root),
    acquire: async () => fake.lease(),
    connect: (lease) =>
      MercuryNativeConnection.open(lease, { requestTimeoutMs: 400, heartbeatIntervalMs: 60_000 }),
    ...(options.binder === false ? {} : { binder }),
    revokeTools: async (chatKey) => {
      toolRevokes.push(`${chatKey}:${fake.methods('session.policy.revoke').length}`)
    }
  })
  cleanups.push(async () => {
    await client.shutdown()
    await fake.close()
    await rm(root, { recursive: true, force: true })
  })
  return { fake, client, grants, binds, toolRevokes }
}

/** Holds every bind planned from now on until the returned release, as a bind still in flight. */
function holdBinds(r: Rig): () => void {
  let release = (): void => {}
  r.binds.held = new Promise<void>((resolve) => (release = resolve))
  return () => {
    r.binds.held = null
    release()
  }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function boundTools(fake: FakeMercuryNativeGateway): string[][] {
  return fake.methods('session.policy.bind').map(({ params }) => {
    const tools =
      isJson(params.policy) && Array.isArray(params.policy.tools) ? params.policy.tools : []
    return tools.flatMap((tool) =>
      isJson(tool) && typeof tool.name === 'string' ? [tool.name] : []
    )
  })
}

function boundRevisions(fake: FakeMercuryNativeGateway): unknown[] {
  return fake
    .methods('session.policy.bind')
    .map(({ params }) => (isJson(params.policy) ? params.policy.revision : null))
}

function policyMethods(fake: FakeMercuryNativeGateway): string[] {
  return fake.requests
    .map(({ method }) => method)
    .filter((method) => method.startsWith('session.policy.') || method === 'prompt.submit')
}

describe('taking an attached chat’s grants back', () => {
  it('revokes the bound policy and binds the narrowed grants before a send made meanwhile leaves', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Research', cwd: null })
    expect(boundTools(r.fake)).toEqual([['delegate_task']])

    r.grants.tools = []
    const revoking = r.client.revokeGrants('chat-1', 'assignment_settled')
    const sent = chat.submit('after the cancel')
    await revoking
    await sent

    expect(policyMethods(r.fake)).toEqual([
      'session.policy.bind',
      'session.policy.revoke',
      'session.policy.bind',
      'prompt.submit'
    ])
    // the owner checks only the revision, so the revoke names exactly the one bound
    expect(r.fake.methods('session.policy.revoke').map(({ params }) => params)).toEqual([
      { session_id: chat.sessionId, revision: 1 }
    ])
    expect(boundTools(r.fake)).toEqual([['delegate_task'], []])
    expect(boundRevisions(r.fake)).toEqual([1, 2])
    // the bridge drops the chat's bindings before the owner revokes, so no call slips through
    expect(r.toolRevokes).toEqual(['chat-1:0'])
    // the revocation this chat caused is no outage
    expect(chat.status.state).toBe('attached')
  })

  it('takes back a bind planned on the old grants as soon as it lands', async () => {
    const r = await rig()
    const release = holdBinds(r)
    const opening = r.client.chat('chat-1', { title: 'Research', cwd: null })
    await until(() => r.binds.planned === 1, 'the first bind to be planned')

    r.grants.tools = []
    // nothing is bound yet, so this queues behind the bind in flight and fences it
    const revoking = r.client.revokeGrants('chat-1', 'assignment_settled')
    release()
    const chat = await opening
    await revoking

    expect(policyMethods(r.fake)).toEqual([
      'session.policy.bind',
      'session.policy.revoke',
      'session.policy.bind'
    ])
    expect(boundTools(r.fake)).toEqual([['delegate_task'], []])
    expect(r.fake.methods('session.policy.revoke').map(({ params }) => params.revision)).toEqual([
      1
    ])
    // the revocation that fenced the held bind runs no second cycle once its grants are bound
    expect(boundRevisions(r.fake)).toEqual([1, 2])
    expect(r.fake.methods('prompt.submit')).toHaveLength(0)
    expect(chat.status.state).toBe('attached')
  })

  it('closes the connection and leaves the chat unavailable when the owner never answers a revoke', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Research', cwd: null })
    r.fake.withhold.add('session.policy.revoke')
    r.grants.tools = []

    await expect(r.client.revokeGrants('chat-1', 'assignment_settled')).rejects.toThrow()
    expect(chat.status.state).not.toBe('attached')
    expect(boundTools(r.fake)).toEqual([['delegate_task']])
  })

  it('binds over a binding the owner holds at another revision instead of closing the connection', async () => {
    const r = await rig()
    const chat = await r.client.chat('chat-1', { title: 'Research', cwd: null })
    const held = r.fake.onlySession().binding
    if (held) {
      // the owner now holds a binding this chat didn't make, so its revoke names a stale revision
      held.revision = 9
    }
    r.grants.tools = []

    await r.client.revokeGrants('chat-1', 'assignment_settled')
    await chat.submit('after the cancel')

    expect(policyMethods(r.fake)).toEqual([
      'session.policy.bind',
      'session.policy.revoke',
      'session.policy.bind',
      'prompt.submit'
    ])
    expect(boundTools(r.fake)).toEqual([['delegate_task'], []])
    expect(chat.status.state).toBe('attached')
  })

  it('rebinds strictly higher than the revision it revoked when no binder plans the grant', async () => {
    const r = await rig({ binder: false })
    const chat = await r.client.chat('chat-1', { title: 'Research', cwd: null })

    await r.client.revokeGrants('chat-1', 'assignment_settled')

    expect(boundRevisions(r.fake)).toEqual([1, 2])
    expect(chat.status.state).toBe('attached')
  })

  it('needs nothing for a chat this client never opened', async () => {
    const r = await rig()
    await r.client.revokeGrants('never-opened', 'assignment_settled')
    expect(r.fake.requests).toHaveLength(0)
  })
})

describe('taking a whole profile’s grants back', () => {
  it('revokes every open chat of that profile, holds their sends, and leaves other profiles bound', async () => {
    const fake = await new FakeMercuryNativeGateway().listen()
    const root = await mkdtemp(join(tmpdir(), 'mercury-profile-fence-'))
    let revision = 0
    const service = new MercurySessionService({
      mercuryRoot: root,
      acquire: async () => fake.lease(),
      connect: (lease) =>
        MercuryNativeConnection.open(lease, { requestTimeoutMs: 400, heartbeatIntervalMs: 60_000 }),
      binder: async () => ({
        grant: { ...emptyMercuryPolicyGrant('bot'), revision: (revision += 1), tools: [] },
        settle: () => {}
      })
    })
    cleanups.push(async () => {
      await service.shutdown()
      await fake.close()
      await rm(root, { recursive: true, force: true })
    })
    const lead = await service.client(REF)
    const other = await service.client({ ...REF, botId: 'other' })
    const first = await lead.chat('lead-1', { title: 'One', cwd: null })
    const second = await lead.chat('lead-2', { title: 'Two', cwd: null })
    const untouched = await other.chat('other-1', { title: 'Other', cwd: null })
    const firstRevision = (sessionId: string | null): unknown => {
      const policy = fake
        .methods('session.policy.bind')
        .find(({ params }) => params.session_id === sessionId)?.params.policy
      return isJson(policy) ? policy.revision : null
    }

    const revoking = service.revokeProfileGrants(REF, 'learning_disabled')
    const sent = first.submit('after the opt-out')
    await revoking
    await sent

    const revoked = fake.methods('session.policy.revoke').map(({ params }) => params)
    expect(revoked).toEqual(
      expect.arrayContaining([
        { session_id: first.sessionId, revision: firstRevision(first.sessionId) },
        { session_id: second.sessionId, revision: firstRevision(second.sessionId) }
      ])
    )
    expect(revoked).toHaveLength(2)
    expect(revoked.some(({ session_id: id }) => id === untouched.sessionId)).toBe(false)
    // the send waited for its chat's new binding, so it follows that chat's second bind
    const order = fake.requests
      .filter(({ params }) => params.session_id === first.sessionId)
      .map(({ method }) => method)
      .filter((method) => method.startsWith('session.policy.') || method === 'prompt.submit')
    expect(order).toEqual([
      'session.policy.bind',
      'session.policy.revoke',
      'session.policy.bind',
      'prompt.submit'
    ])
    expect([first, second, untouched].map(({ status }) => status.state)).toEqual([
      'attached',
      'attached',
      'attached'
    ])
  })
})
