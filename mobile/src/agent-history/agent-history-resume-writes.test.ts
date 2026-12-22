import { describe, expect, it } from 'vitest'
import { createFakeBridgePortPair } from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { createFakeRpcClient, type FakeRpcClient } from '../mobile-web-shell/bridge-host-test-fakes'
import { isRpcDeliveryUnknown, markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { resumeAiVaultSessionInTerminal } from '../session/ai-vault-resume-launch'
import { prepareMobileAiVaultSessionResume } from '../session/ai-vault-resume-preparation'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'

// Every case runs on the page's bridged client and on the same fake directly, and the two verdicts
// are compared, so a change that moved native behaviour cannot pass a written-down expectation.

const LAUNCH = { command: 'codex resume abc' }

/** The one home shape that makes a Codex resume ask the host to repin at all. */
const LEGACY_CODEX_HOME = '/Users/ada/Library/Application Support/quirky/codex-runtime-home/home'

const SESSION: AiVaultSession = {
  id: 'codex:legacy-1',
  executionHostId: 'local',
  agent: 'codex',
  sessionId: 'legacy-1',
  title: 'Resume me',
  cwd: '/Users/ada/repo',
  branch: 'main',
  model: null,
  filePath: `${LEGACY_CODEX_HOME}/sessions/2026/07/20/rollout-a.jsonl`,
  codexHome: LEGACY_CODEX_HOME,
  createdAt: null,
  updatedAt: null,
  modifiedAt: '2026-07-20T00:00:00.000Z',
  messageCount: 2,
  totalTokens: 10,
  previewMessages: [],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: '',
  subagent: null
}

type Verdict = { message: string; deliveryUnknown: boolean }
type Caller = Parameters<typeof resumeAiVaultSessionInTerminal>[0]
type Request = FakeRpcClient['requests'][number]
type Flush = () => Promise<void>

async function verdictOf(run: Promise<unknown>): Promise<Verdict> {
  try {
    await run
    return { message: '(resolved)', deliveryUnknown: false }
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
      deliveryUnknown: isRpcDeliveryUnknown(error)
    }
  }
}

// Waited for, because a later write is only made once the earlier one has crossed back.
async function nthRequest(rpc: FakeRpcClient, flush: Flush, index: number): Promise<Request> {
  for (let attempt = 0; attempt < 10 && rpc.requests.length <= index; attempt += 1) {
    await flush()
  }
  const request = rpc.requests[index]
  if (request === undefined) {
    throw new Error(`request ${index} never reached the shell (saw ${rpc.requests.length})`)
  }
  return request
}

async function bridgedClient() {
  const pair = createFakeBridgePortPair()
  await pair.flush()
  return pair
}

/** Starts the same call on both transports and settles its requests in order. */
async function bothLegs<T>(
  start: (caller: Caller) => Promise<T>,
  settle: ((request: Request) => void)[]
): Promise<{ bridged: T; direct: T }> {
  const leg = async (caller: Caller, rpc: FakeRpcClient, flush: Flush) => {
    const run = start(caller)
    for (const [index, answer] of settle.entries()) {
      answer(await nthRequest(rpc, flush, index))
    }
    await flush()
    return run
  }
  const pair = await bridgedClient()
  const bridged = await leg(pair.client, pair.rpc, pair.flush)
  const native = createFakeRpcClient()
  const direct = await leg(native, native, async () => {})
  return { bridged, direct }
}

const resume = (caller: Caller) => verdictOf(resumeAiVaultSessionInTerminal(caller, 'wt-1', LAUNCH))
const reply = (response: RpcResponse) => (request: Request) => request.resolve(response)
const createdTerminal = reply(rpcOk({ tab: { type: 'terminal', id: 'tab-1', terminal: 'pty-1' } }))

describe('a resume write through the bridge answers the caller as the native client does', () => {
  it('raises the host message on a refused create, on both transports', async () => {
    const { bridged, direct } = await bothLegs(resume, [
      reply(rpcFail('No room for a terminal.', 'busy'))
    ])
    expect(bridged).toEqual(direct)
    expect(bridged).toEqual({ message: 'No room for a terminal.', deliveryUnknown: false })
  })

  // Without the mark crossing, a timed-out create reads as definite and a retry duplicates it.
  it('keeps a lost reply ambiguous rather than reporting a failure the user can retry blindly', async () => {
    const { bridged, direct } = await bothLegs(resume, [
      (request) =>
        request.reject(
          markRpcDeliveryUnknown(new Error('Request timed out: session.tabs.createTerminal'))
        )
    ])
    expect(bridged.deliveryUnknown).toBe(true)
    expect(bridged).toEqual(direct)
  })

  // No direct leg: a fake RPC client has no door to shut.
  it('leaves a write in flight when the shell goes ambiguous, not failed', async () => {
    const pair = await bridgedClient()
    const bridged = resume(pair.client)
    await nthRequest(pair.rpc, pair.flush, 0)
    // The desktop may already have run the in-flight create.
    pair.host.dispose()
    await pair.flush()
    expect((await bridged).deliveryUnknown).toBe(true)
  })

  it.each([
    {
      title: 'raises the host message on a refused send, which no earlier case reached',
      send: rpcFail('That terminal is gone.', 'busy'),
      message: 'That terminal is gone.'
    },
    {
      title: 'says the terminal is locked when the send is accepted and refuses in-band',
      send: rpcOk({ send: { accepted: false } }),
      message: 'Terminal input is locked'
    },
    {
      title: 'resolves through both writes when the host takes them, on both transports',
      send: rpcOk({ send: { accepted: true } }),
      message: '(resolved)'
    }
  ])('$title', async ({ send, message }) => {
    const { bridged, direct } = await bothLegs(resume, [createdTerminal, reply(send)])
    expect(bridged).toEqual(direct)
    expect(bridged).toEqual({ message, deliveryUnknown: false })
  })

  it('resumes on the shared home when an older host cannot prepare, through the bridge too', async () => {
    const { bridged, direct } = await bothLegs(
      (caller) => prepareMobileAiVaultSessionResume(caller, SESSION),
      [reply(rpcFail('Unknown method', 'method_not_found'))]
    )
    expect(bridged).toEqual(direct)
    expect(bridged.codexHome).toBe(LEGACY_CODEX_HOME)
  })
})
