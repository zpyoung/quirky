import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LedgerError } from '../../../../shared/ledger'
import { RPC_PARAMS_BY_METHOD } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { classifyMethod } from '../../../../shared/public-rpc/method-classification'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { BrainstormPathError } from '../../../native-chat/brainstorm/brainstorm-session-store'
import { eraseRpcMethods, type RpcContext } from '../core'
import { SESSION_CALLER_ONLY_METHODS } from '../orchestration-session-caller'
import { MOBILE_AGENT_SESSION_RPC_METHODS } from '../../runtime-rpc/runtime-rpc-mobile-agent-session-methods'
import { STRUCTURED_AGENT_SESSION_BRAINSTORM_METHODS } from './structured-agent-session-brainstorm'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session-wire-refusals'

const SESSION = 'session-alpha'
const envelope = {
  sessionId: SESSION,
  clientOperationId: '1800000000000-00000000000000000000000000000001',
  expectedRuntimeFence: 1,
  payloadFingerprint: 'f'.repeat(64)
}

const AGENT_SIDE = ['step', 'status', 'decide', 'reply', 'mock', 'spec'].map(
  (name) => `agentSession.brainstorm.${name}`
)
const CLIENT_SIDE = [
  'start',
  'submit',
  'draft',
  'comment',
  'change',
  'confirmEdit',
  'continue',
  'remind',
  'resume',
  'readMock',
  'readSpec',
  'readDraft'
].map((name) => `agentSession.brainstorm.${name}`)

const AGENT_SIDE_PARAMS: Record<string, Record<string, unknown>> = {
  'agentSession.brainstorm.step': { envelope, file: '/scratch/step.json' },
  'agentSession.brainstorm.status': { envelope, text: 'Reading' },
  'agentSession.brainstorm.decide': { envelope, file: '/scratch/decisions.json' },
  'agentSession.brainstorm.reply': { envelope, threadId: 'thread-1', text: 'Done' },
  'agentSession.brainstorm.mock': {
    envelope,
    file: '/scratch/mock.html',
    version: 2,
    screensFile: '/scratch/screens.json',
    changedFile: '/scratch/changed.json'
  },
  'agentSession.brainstorm.spec': { envelope, file: '/scratch/spec.md' }
}

function fakeBrainstorms(files: Record<string, string> = {}) {
  return {
    readScratch: vi.fn(async (_sessionId: string, file: string) => {
      const content = files[file]
      if (content === undefined) {
        throw new BrainstormPathError('No such file in the scratch folder')
      }
      return content
    }),
    postStep: vi.fn(async (): Promise<unknown> => ({ ok: true, stepId: '0003' })),
    status: vi.fn(async (): Promise<unknown> => ({ ok: true })),
    decide: vi.fn(async (_sessionId: string, decisions: readonly unknown[]): Promise<unknown> => ({
      ok: true,
      count: decisions.length
    })),
    reply: vi.fn(async (): Promise<unknown> => ({ ok: true })),
    mock: vi.fn(async (_sessionId: string, input: { version: number }): Promise<unknown> => ({
      ok: true,
      version: input.version
    })),
    spec: vi.fn(async (): Promise<unknown> => ({ ok: true, path: '/folder/logic.md' })),
    start: vi.fn(async (_sessionId: string, input: { admit?: () => void }): Promise<unknown> => {
      input.admit?.()
      return { ok: true, brainstormId: 'b-1', slug: 'idea' }
    }),
    ownerAction: vi.fn(async (): Promise<unknown> => ({ ok: true })),
    readMock: vi.fn(async (): Promise<unknown> => ({ html: '<p>x</p>', screens: [] })),
    readSpec: vi.fn(async (): Promise<unknown> => ({ markdown: '# S', path: '/folder/logic.md' })),
    readDraft: vi.fn(async (): Promise<unknown> => ({ draft: null }))
  }
}

type FakeBrainstorms = ReturnType<typeof fakeBrainstorms>

let runtimeFence = 1

function installHost(brainstorms: FakeBrainstorms) {
  const host = {
    sessionAgent: (): string | null => 'claude',
    brainstorms,
    brainstormAgentLaunch: undefined,
    deps: { store: { getRecord: () => ({ lease: { runtimeFence } }) } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the brainstorm methods use only sessionAgent, brainstorms, brainstormAgentLaunch and the record store of the host.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  return host
}

function contextFor(sessionId: string | undefined, instructions: unknown = 'Ask about mobile.') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the brainstorm methods read only orchestrationCaller, clientKind and the runtime's host installer and store settings.
  return {
    runtime: {
      ensureStructuredAgentSessionHost: vi.fn(async () => undefined),
      requireStore: () => ({ getSettings: () => ({ brainstormInstructions: instructions }) })
    },
    ...(sessionId ? { orchestrationCaller: { sessionId } } : {})
  } as unknown as RpcContext
}

async function run(
  name: string,
  params: Record<string, unknown>,
  ctx: RpcContext = contextFor(SESSION)
): Promise<unknown> {
  const method = eraseRpcMethods(STRUCTURED_AGENT_SESSION_BRAINSTORM_METHODS).find(
    (each) => each.name === name
  )
  if (!method?.params) {
    throw new Error(`no method ${name}`)
  }
  return method.handler(method.params.parse(params), ctx)
}

async function failure(promise: Promise<unknown>): Promise<LedgerError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof LedgerError)) {
    throw new Error('expected a LedgerError')
  }
  return error
}

let brainstorms: FakeBrainstorms
let host: ReturnType<typeof installHost>

beforeEach(() => {
  brainstorms = fakeBrainstorms({
    '/scratch/step.json': JSON.stringify({ v: 1, kind: 'questions' }),
    '/scratch/decisions.json': JSON.stringify([
      {
        id: 'scope',
        stage: 'gray-areas',
        area: 'Scope',
        label: 'Scope',
        value: 'CSV',
        status: 'confirmed'
      }
    ]),
    '/scratch/mock.html': '<p>mock</p>',
    '/scratch/screens.json': JSON.stringify([{ id: 'home' }]),
    '/scratch/changed.json': JSON.stringify(['home']),
    '/scratch/spec.md': '# Spec'
  })
  host = installHost(brainstorms)
})

afterEach(() => setStructuredAgentSessionHost(null))

describe('the brainstorm method table', () => {
  it('declares every agent-side and client-side method once, each with a params schema', () => {
    const names = STRUCTURED_AGENT_SESSION_BRAINSTORM_METHODS.map((method) => method.name)

    expect([...names].sort()).toEqual([...AGENT_SIDE, ...CLIENT_SIDE].sort())
    for (const name of names) {
      expect(Object.hasOwn(RPC_PARAMS_BY_METHOD, name), name).toBe(true)
    }
  })

  it('lets only the agent-side methods act as the calling chat, and phones call only the owner side', () => {
    expect(
      [...SESSION_CALLER_ONLY_METHODS].filter((name) => name.includes('.brainstorm.')).sort()
    ).toEqual([...AGENT_SIDE].sort())
    const phone: readonly string[] = MOBILE_AGENT_SESSION_RPC_METHODS
    expect(CLIENT_SIDE.filter((name) => !phone.includes(name))).toEqual([])
    expect(AGENT_SIDE.filter((name) => phone.includes(name))).toEqual([])
  })

  it('marks the answers the agent acts on destructive, and the rest of the surface unstable', () => {
    expect(classifyMethod('agentSession.brainstorm.submit')).toMatchObject({
      kind: 'unstable',
      destructive: { category: 'permission-answers' }
    })
    expect(classifyMethod('agentSession.brainstorm.confirmEdit')).toMatchObject({
      destructive: { category: 'permission-answers' }
    })
    expect(classifyMethod('agentSession.brainstorm.step')).toEqual({ kind: 'unstable' })
  })
})

describe('the agent-side methods', () => {
  it.each(AGENT_SIDE)('%s refuses a caller that is not a chat session', async (name) => {
    const error = await failure(run(name, AGENT_SIDE_PARAMS[name] ?? {}, contextFor(undefined)))

    expect(error.code).toBe('session-refused')
    for (const call of Object.values(brainstorms)) {
      expect(call).not.toHaveBeenCalled()
    }
  })

  it.each(AGENT_SIDE)(
    '%s refuses an envelope naming another chat than the caller',
    async (name) => {
      const error = await failure(
        run(name, AGENT_SIDE_PARAMS[name] ?? {}, contextFor('session-beta'))
      )

      expect(error.code).toBe('session-refused')
      for (const call of Object.values(brainstorms)) {
        expect(call).not.toHaveBeenCalled()
      }
    }
  )

  it('refuses a chat this host does not hold', async () => {
    host.sessionAgent = () => null

    const error = await failure(
      run(
        'agentSession.brainstorm.status',
        AGENT_SIDE_PARAMS['agentSession.brainstorm.status'] ?? {}
      )
    )

    expect(error.code).toBe('session-refused')
  })

  it('step reads the file from the scratch folder and posts its content', async () => {
    const result = await run('agentSession.brainstorm.step', {
      envelope,
      file: '/scratch/step.json'
    })

    expect(result).toEqual({ stepId: '0003' })
    expect(brainstorms.readScratch).toHaveBeenCalledWith(
      SESSION,
      '/scratch/step.json',
      expect.any(Number)
    )
    expect(brainstorms.postStep).toHaveBeenCalledWith(SESSION, { v: 1, kind: 'questions' })
  })

  it('step carries an invalid step back with its error and field', async () => {
    brainstorms.postStep.mockResolvedValueOnce({
      ok: false,
      reason: 'invalid-step',
      error: 'questions: must have 1 to 4 item(s), got 0',
      field: 'questions'
    })

    const error = await failure(
      run('agentSession.brainstorm.step', { envelope, file: '/scratch/step.json' })
    )

    expect(error.code).toBe('invalid-step')
    expect(error.details).toEqual({
      error: 'questions: must have 1 to 4 item(s), got 0',
      field: 'questions'
    })
    expect(error.message).toContain('must have 1 to 4')
  })

  it.each([['step-open'], ['no-brainstorm']])('step reports %s by its reason', async (reason) => {
    brainstorms.postStep.mockResolvedValueOnce({ ok: false, reason })

    const error = await failure(
      run('agentSession.brainstorm.step', { envelope, file: '/scratch/step.json' })
    )

    expect(error.code).toBe(reason)
  })

  it('refuses a path outside the scratch folder with bad-path before anything is posted', async () => {
    const error = await failure(
      run('agentSession.brainstorm.step', { envelope, file: '/etc/passwd' })
    )

    expect(error.code).toBe('bad-path')
    expect(brainstorms.postStep).not.toHaveBeenCalled()
  })

  it('refuses a step file that is not JSON as an invalid step', async () => {
    brainstorms.readScratch.mockResolvedValueOnce('{oops')

    const error = await failure(
      run('agentSession.brainstorm.step', { envelope, file: '/scratch/step.json' })
    )

    expect(error.code).toBe('invalid-step')
    expect(brainstorms.postStep).not.toHaveBeenCalled()
  })

  it('status passes the fields without the envelope', async () => {
    const result = await run('agentSession.brainstorm.status', {
      envelope,
      text: 'Reading',
      stage: 'gray-areas',
      clear: false
    })

    expect(result).toEqual({ ok: true })
    expect(brainstorms.status).toHaveBeenCalledWith(SESSION, {
      text: 'Reading',
      stage: 'gray-areas',
      clear: false
    })
  })

  it('decide validates the decisions in the file and returns their count', async () => {
    expect(
      await run('agentSession.brainstorm.decide', { envelope, file: '/scratch/decisions.json' })
    ).toEqual({ count: 1 })

    brainstorms.readScratch.mockResolvedValueOnce(JSON.stringify([{ id: 'x', status: 'maybe' }]))
    const error = await failure(
      run('agentSession.brainstorm.decide', { envelope, file: '/scratch/decisions.json' })
    )
    expect(error.code).toBe('invalid-step')
    expect(brainstorms.decide).toHaveBeenCalledTimes(1)
  })

  it('decide tells the agent which confirmed decisions need an edit card', async () => {
    brainstorms.decide.mockResolvedValueOnce({
      ok: false,
      reason: 'decision-confirmed',
      decisionIds: ['columns']
    })

    const error = await failure(
      run('agentSession.brainstorm.decide', { envelope, file: '/scratch/decisions.json' })
    )

    expect(error.code).toBe('invalid-step')
    expect(error.message).toContain('columns')
    expect(error.message).toContain('edit-card')
  })

  it('reply, mock and spec reach the host with what the agent wrote', async () => {
    expect(
      await run('agentSession.brainstorm.reply', {
        envelope,
        threadId: 'thread-1',
        text: 'Done',
        resolve: 'addressed'
      })
    ).toEqual({ ok: true })
    expect(brainstorms.reply).toHaveBeenCalledWith(SESSION, {
      threadId: 'thread-1',
      text: 'Done',
      resolve: 'addressed'
    })

    expect(
      await run(
        'agentSession.brainstorm.mock',
        AGENT_SIDE_PARAMS['agentSession.brainstorm.mock'] ?? {}
      )
    ).toEqual({ version: 2 })
    expect(brainstorms.mock).toHaveBeenCalledWith(SESSION, {
      html: '<p>mock</p>',
      version: 2,
      screens: [{ id: 'home' }],
      changed: ['home']
    })

    expect(
      await run('agentSession.brainstorm.spec', { envelope, file: '/scratch/spec.md' })
    ).toEqual({ path: '/folder/logic.md' })
    expect(brainstorms.spec).toHaveBeenCalledWith(SESSION, '# Spec')
  })
})

describe('the client-side methods', () => {
  const answer = { kind: 'approaches', pick: 'client' }

  it('start passes the idea with the owner standing instructions', async () => {
    expect(await run('agentSession.brainstorm.start', { envelope, idea: 'CSV export' })).toEqual({
      brainstormId: 'b-1'
    })
    expect(brainstorms.start).toHaveBeenCalledWith(SESSION, {
      idea: 'CSV export',
      instructions: 'Ask about mobile.',
      operationId: envelope.clientOperationId,
      admit: expect.any(Function)
    })
  })

  it.each([
    ['start', { idea: 'CSV export' }],
    ['submit', { stepId: '0001', answer: { kind: 'approaches', pick: 'client' } }]
  ])('%s is refused when the chat moved to a newer runtime', async (name, params) => {
    runtimeFence = 3
    try {
      const error = await run(`agentSession.brainstorm.${name}`, { envelope, ...params }).then(
        () => null,
        (caught: unknown) => caught
      )
      expect(isAgentSessionRefusalError(error) && error.refusal.details).toEqual({
        reason: 'fenceStale',
        currentFence: 3
      })
      expect(brainstorms.ownerAction).not.toHaveBeenCalled()
    } finally {
      runtimeFence = 1
    }
  })

  it('start sends no instructions that are not text or are over 8000 characters', async () => {
    await run('agentSession.brainstorm.start', { envelope, idea: 'a' }, contextFor(SESSION, 42))
    await run(
      'agentSession.brainstorm.start',
      { envelope, idea: 'b' },
      contextFor(SESSION, 'x'.repeat(8001))
    )

    const operationId = envelope.clientOperationId
    expect(brainstorms.start).toHaveBeenNthCalledWith(1, SESSION, {
      idea: 'a',
      instructions: '',
      operationId,
      admit: expect.any(Function)
    })
    expect(brainstorms.start).toHaveBeenNthCalledWith(2, SESSION, {
      idea: 'b',
      instructions: '',
      operationId,
      admit: expect.any(Function)
    })
  })

  it.each([['already-active'], ['unwritable'], ['no-workspace']])(
    'start reports %s by its reason',
    async (reason) => {
      brainstorms.start.mockResolvedValueOnce({ ok: false, reason })

      const error = await failure(run('agentSession.brainstorm.start', { envelope, idea: 'x' }))

      expect(error.code).toBe(reason)
    }
  )

  it('turns each owner call into the one action it names', async () => {
    const calls: [string, Record<string, unknown>, unknown][] = [
      ['submit', { stepId: '0001', answer }, { kind: 'submit', stepId: '0001', answer }],
      [
        'draft',
        { stepId: '0001', draft: { a: 1 } },
        { kind: 'draft', stepId: '0001', draft: { a: 1 } }
      ],
      [
        'comment',
        { blockId: 'spec:intro', text: 'Hm', threadId: 't-1' },
        { kind: 'comment', blockId: 'spec:intro', text: 'Hm', threadId: 't-1' }
      ],
      [
        'change',
        { decisionId: 'columns', to: 'Every field' },
        { kind: 'change', decisionId: 'columns', to: 'Every field' }
      ],
      [
        'confirmEdit',
        { stepId: '0002', decision: 'cancel' },
        { kind: 'confirm-edit', stepId: '0002', decision: 'cancel' }
      ],
      ['continue', {}, { kind: 'continue' }],
      ['remind', {}, { kind: 'remind' }]
    ]

    for (const [name, params, action] of calls) {
      await run(`agentSession.brainstorm.${name}`, { envelope, ...params })
      expect(brainstorms.ownerAction).toHaveBeenLastCalledWith(SESSION, action)
    }
    expect(brainstorms.ownerAction).toHaveBeenCalledTimes(calls.length)
  })

  it('answers each call with its own result shape', async () => {
    brainstorms.ownerAction.mockResolvedValueOnce({ ok: true, threadId: 'thread-9' })
    expect(
      await run('agentSession.brainstorm.comment', { envelope, blockId: 'spec:a', text: 'x' })
    ).toEqual({ threadId: 'thread-9' })

    brainstorms.ownerAction.mockResolvedValueOnce({ ok: true, sessionId: 'codex_new' })
    expect(await run('agentSession.brainstorm.resume', { envelope, agent: 'codex' })).toEqual({
      sessionId: 'codex_new'
    })
    expect(brainstorms.ownerAction).toHaveBeenLastCalledWith(
      SESSION,
      { kind: 'resume', agent: 'codex' },
      { instructions: 'Ask about mobile.' }
    )

    expect(
      await run('agentSession.brainstorm.submit', { envelope, stepId: '0001', answer })
    ).toEqual({
      ok: true
    })
  })

  it('resume in place answers with the chat it was asked about', async () => {
    expect(await run('agentSession.brainstorm.resume', { envelope })).toEqual({
      sessionId: SESSION
    })
    expect(brainstorms.ownerAction).toHaveBeenLastCalledWith(
      SESSION,
      { kind: 'resume' },
      { instructions: 'Ask about mobile.' }
    )
  })

  it.each([['stale-step'], ['not-open'], ['no-brainstorm']])(
    'reports a refused action by its reason: %s',
    async (reason) => {
      brainstorms.ownerAction.mockResolvedValueOnce({ ok: false, reason })

      const error = await failure(
        run('agentSession.brainstorm.submit', { envelope, stepId: '0001', answer })
      )

      expect(error.code).toBe(reason)
    }
  )

  it('lets the host launch an agent only with the context of the request that asked', async () => {
    await run('agentSession.brainstorm.submit', { envelope, stepId: '0001', answer })

    expect(host.brainstormAgentLaunch).toEqual(expect.any(Function))
  })

  it('reads the owner side from the session alone, as any client of the chat may', async () => {
    const owner = contextFor(undefined)

    expect(
      await run('agentSession.brainstorm.readMock', { sessionId: SESSION, version: 1 }, owner)
    ).toEqual({ html: '<p>x</p>', screens: [] })
    expect(await run('agentSession.brainstorm.readSpec', { sessionId: SESSION }, owner)).toEqual({
      markdown: '# S',
      path: '/folder/logic.md'
    })
    brainstorms.readDraft.mockResolvedValueOnce({ draft: { a: 1 } })
    expect(
      await run('agentSession.brainstorm.readDraft', { sessionId: SESSION, stepId: '0001' }, owner)
    ).toEqual({ draft: { a: 1 } })
  })

  it('reports a read of a chat with no brainstorm, or a mock never registered, as an error', async () => {
    brainstorms.readMock.mockResolvedValueOnce(null)
    brainstorms.readSpec.mockResolvedValueOnce(null)
    brainstorms.readDraft.mockResolvedValueOnce(null)

    for (const [name, params] of [
      ['readMock', { sessionId: SESSION, version: 1 }],
      ['readSpec', { sessionId: SESSION }],
      ['readDraft', { sessionId: SESSION, stepId: '0001' }]
    ] as const) {
      const error = await failure(run(`agentSession.brainstorm.${name}`, params))
      expect(error.code, name).toBe('no-brainstorm')
    }
  })

  it('refuses a mock larger than the read limit', async () => {
    brainstorms.readMock.mockResolvedValueOnce({
      html: 'x'.repeat(2 * 1024 * 1024 + 1),
      screens: []
    })

    const error = await failure(
      run('agentSession.brainstorm.readMock', { sessionId: SESSION, version: 1 })
    )

    expect(error.code).toBe('bad-path')
  })
})
