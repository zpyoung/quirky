import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../../../shared/avatar/avatar-agent-contract'
import { AVATAR_VERIFIED_HOLD_CAPABILITY } from '../../../../../shared/avatar/avatar-capability'
import {
  AVATAR_FLOOR_REQUEST_ID_PREFIX,
  AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX
} from '../../../../../shared/avatar/avatar-types'
import type { AskEnvelope } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskSpec } from '../../../../../shared/fork-ask-question-tool/ask-question-schema'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../../ipc/desktop-renderer-runtime-capabilities'
import type { RpcContext } from '../../core'
import type { RpcCallerIdentity } from '../../rpc-caller-identity'
import { createAskRpcHarness, type AskRpcHarness } from './ask-rpc-test-harness'

const APPROVAL_SPEC: AskSpec = {
  questions: [
    {
      id: 'approve',
      type: 'confirm',
      header: 'Approval needed',
      question: 'Script wants to: delete the workspace',
      required: true,
      default: false
    }
  ]
}
const YES = { approve: { value: true, source: 'input' } }

const LOCAL_CLI: RpcCallerIdentity = { kind: 'local-cli' }
const DESKTOP: RpcCallerIdentity = { kind: 'desktop' }
const PAIRED_DEVICE: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'device-1' }

describe('ask.answer for an approval prompt', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
  })
  afterEach(() => harness.cleanup())

  async function registerApproval(): Promise<string> {
    const { askId } = await h.registry.register(
      APPROVAL_SPEC,
      { paneKey: null, worktreeId: null },
      { requestId: 'approval-workspace-delete-3f1c' }
    )
    return askId
  }

  it.each<[string, RpcCallerIdentity | undefined, RpcContext['clientKind']]>([
    ['no caller identity', undefined, undefined],
    ['the local CLI an agent runs', LOCAL_CLI, undefined],
    ['a CLI paired to the runtime by a pairing code', PAIRED_DEVICE, 'runtime'],
    ['a paired device with no declared client kind', PAIRED_DEVICE, undefined],
    ['a mobile-scoped call with no caller identity', undefined, 'mobile']
  ])('refuses an answer from %s and leaves the ask pending', async (_name, caller, clientKind) => {
    const askId = await registerApproval()

    await expect(
      h.call('ask.answer', { askId, answers: YES, skipped: [] }, { caller, clientKind })
    ).rejects.toMatchObject({ code: 'unauthorized', reason: 'approval_requires_user' })

    expect(h.askDb.getAsk(askId)?.status).toBe('registered')
  })

  it('accepts the answer from the desktop app, so the user can approve', async () => {
    const askId = await registerApproval()
    const wait = h.call('ask.wait', { askId, chunkMs: 5000 })

    const result = await h.call(
      'ask.answer',
      { askId, answers: YES, skipped: [] },
      { caller: DESKTOP }
    )

    expect(result).toEqual({ committed: true })
    expect(await wait).toMatchObject({ status: 'answered', askId } satisfies Partial<AskEnvelope>)
  })

  it("accepts the answer from the user's paired phone", async () => {
    const askId = await registerApproval()

    const result = await h.call(
      'ask.answer',
      { askId, answers: YES, skipped: [] },
      { caller: PAIRED_DEVICE, clientKind: 'mobile' }
    )

    expect(result).toEqual({ committed: true })
  })

  it('still lets any caller answer an ordinary ask', async () => {
    const { askId } = await h.registry.register(
      { questions: [{ id: 'q1', type: 'text', question: 'Name?' }] },
      { paneKey: null, worktreeId: null },
      { requestId: 'req_plain' }
    )

    const result = await h.call(
      'ask.answer',
      { askId, answers: { q1: { value: 'Ada', source: 'input' } }, skipped: [] },
      { caller: LOCAL_CLI }
    )

    expect(result).toEqual({ committed: true })
  })
})

describe("ask.answer and ask.cancel for the avatar's floor hold", () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
  })
  afterEach(() => harness.cleanup())

  const FLOOR_SPEC: AskSpec = {
    questions: [{ id: 'allow', type: 'confirm', question: 'Allow it?', required: true }]
  }
  const ALLOW = { allow: { value: true, source: 'input' } }

  async function registerFloorHold(): Promise<string> {
    const { askId } = await h.registry.register(
      FLOOR_SPEC,
      { paneKey: null, worktreeId: null },
      { requestId: `${AVATAR_FLOOR_REQUEST_ID_PREFIX}4b2e` }
    )
    return askId
  }

  it.each<[string, RpcCallerIdentity | undefined, RpcContext['clientKind']]>([
    ['the local CLI an agent runs', LOCAL_CLI, undefined],
    ['a CLI paired to the runtime by a pairing code', PAIRED_DEVICE, 'runtime'],
    ['the avatar itself', { kind: 'avatar', sessionId: 'avatar-session' }, undefined]
  ])('refuses an answer or a cancel from %s', async (_name, caller, clientKind) => {
    const askId = await registerFloorHold()

    await expect(
      h.call('ask.answer', { askId, answers: ALLOW, skipped: [] }, { caller, clientKind })
    ).rejects.toMatchObject({ code: 'unauthorized', reason: 'avatar_floor_requires_user' })
    await expect(h.call('ask.cancel', { askId }, { caller, clientKind })).rejects.toMatchObject({
      code: 'unauthorized',
      reason: 'avatar_floor_requires_user'
    })

    expect(h.askDb.getAsk(askId)?.status).toBe('registered')
  })

  it.each<[string, RpcCallerIdentity, RpcContext['clientKind']]>([
    ['the desktop app', DESKTOP, undefined],
    ["the user's paired phone", PAIRED_DEVICE, 'mobile']
  ])('accepts the answer from %s', async (_name, caller, clientKind) => {
    const askId = await registerFloorHold()

    const result = await h.call(
      'ask.answer',
      { askId, answers: ALLOW, skipped: [] },
      { caller, clientKind }
    )

    expect(result).toEqual({ committed: true })
  })
})

describe('ask.answer for a verified avatar hold', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
  })
  afterEach(() => harness.cleanup())

  const SPEC: AskSpec = {
    questions: [{ id: 'allow', type: 'confirm', question: 'Allow it?', required: true }]
  }
  const ALLOW = { allow: { value: true, source: 'input' } }

  async function registerVerifiedHold(): Promise<string> {
    const { askId } = await h.registry.register(
      SPEC,
      { paneKey: null, worktreeId: null },
      { requestId: `${AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX}9c1d` }
    )
    return askId
  }

  it('refuses a runtime client that cannot show what it approves, naming the update line', async () => {
    const askId = await registerVerifiedHold()

    await expect(
      h.call(
        'ask.answer',
        { askId, answers: ALLOW, skipped: [] },
        { caller: PAIRED_DEVICE, clientKind: 'mobile', clientCapabilities: [] }
      )
    ).rejects.toMatchObject({
      code: 'unauthorized',
      reason: 'client_cannot_verify',
      message: expect.stringContaining(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)
    })

    expect(h.askDb.getAsk(askId)?.status).toBe('registered')
  })

  it('still asks for the user first when a capable client is not one', async () => {
    const askId = await registerVerifiedHold()

    await expect(
      h.call(
        'ask.answer',
        { askId, answers: ALLOW, skipped: [] },
        {
          caller: LOCAL_CLI,
          clientKind: 'runtime',
          clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
        }
      )
    ).rejects.toMatchObject({ reason: 'avatar_floor_requires_user' })
  })

  it('accepts the desktop app answering in-process', async () => {
    const askId = await registerVerifiedHold()

    const result = await h.call(
      'ask.answer',
      { askId, answers: ALLOW, skipped: [] },
      { caller: DESKTOP }
    )

    expect(result).toEqual({ committed: true })
  })

  it('accepts a verified answer through the desktop renderer runtime transport', async () => {
    const askId = await registerVerifiedHold()

    const result = await h.call(
      'ask.answer',
      { askId, answers: ALLOW, skipped: [] },
      {
        caller: DESKTOP,
        clientKind: 'runtime',
        clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
      }
    )

    expect(result).toEqual({ committed: true })
    expect(h.askDb.getAsk(askId)?.status).toBe('answered')
    await expect(h.call('ask.wait', { askId })).resolves.toMatchObject({
      status: 'answered',
      askId,
      answers: ALLOW
    })
  })

  it('accepts a phone that announces the verified-hold capability', async () => {
    const askId = await registerVerifiedHold()

    const result = await h.call(
      'ask.answer',
      { askId, answers: ALLOW, skipped: [] },
      {
        caller: PAIRED_DEVICE,
        clientKind: 'mobile',
        clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
      }
    )

    expect(result).toEqual({ committed: true })
  })
})
