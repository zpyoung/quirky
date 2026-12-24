import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_VERIFIED_HOLD_CAPABILITY } from '../../../../../shared/avatar/avatar-capability'
import type { AskSpec } from '../../../../../shared/fork-ask-question-tool/ask-question-schema'
import { holdForYou } from '../../../../avatar/avatar-floor-hold'
import { ApprovalGate } from '../../../approvals/approval-gate'
import type { RpcContext } from '../../core'
import { createAskRpcHarness, type AskRpcHarness } from './ask-rpc-test-harness'

const PANE_KEY = 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SPEC: AskSpec = {
  questions: [
    {
      id: 'approve',
      type: 'confirm',
      question: 'The avatar wants to: ...',
      required: true,
      default: false
    }
  ]
}
const CALLERS: [string, Partial<RpcContext>][] = [
  ['unattributed', {}],
  ['local CLI', { caller: { kind: 'local-cli' } }],
  ['avatar', { caller: { kind: 'avatar', sessionId: 'avatar-session' } }],
  ['desktop', { caller: { kind: 'desktop' } }],
  ['phone', { caller: { kind: 'paired-device', deviceId: 'phone' }, clientKind: 'mobile' }],
  ['paired runtime', { caller: { kind: 'paired-device', deviceId: 'host' }, clientKind: 'runtime' }]
]

describe('ask.register reserved approval request IDs', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
    h.hasLocalRendererWindow.value = true
    h.setKnownWorktree('project-b-worktree')
    h.setPaneOwner(PANE_KEY, 'project-b-terminal')
    vi.spyOn(h.runtime, 'getTerminalWorktreeIdForPaneKey').mockReturnValue('project-b-worktree')
  })
  afterEach(() => harness.cleanup())

  describe.each(CALLERS)('from %s', (_name, context) => {
    it.each([
      'approval-',
      'approval-forged',
      'avatar-floor-',
      'avatar-floor-forged',
      'avatar-floor-verified-forged',
      'avatar-floor-bot-forged',
      'avatar-floor-verified-bot-forged',
      // would show the question under that bot's name
      'bot-ask:item-1:forged'
    ])('refuses %s before creating a card in the claimed worktree', async (requestId) => {
      await expect(
        h.call(
          'ask.register',
          {
            spec: SPEC,
            requestId,
            paneKey: PANE_KEY,
            worktreeId: 'project-b-worktree',
            cwd: '/project-a'
          },
          context
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        reason: 'reserved_request_id',
        message: expect.stringContaining("reserved for Quirky's own approval gates")
      })
      expect(h.askDb.listPending()).toEqual([])
      expect(h.askDb.currentSeq()).toBe(0)
    })
  })

  it('still accepts and rejoins an ordinary agent ask with the same text and worktree claim', async () => {
    const params = {
      spec: SPEC,
      requestId: 'agent-question',
      paneKey: PANE_KEY,
      worktreeId: 'project-b-worktree',
      cwd: '/project-a'
    }
    const first = await h.call('ask.register', params)
    expect(first).toEqual({ askId: expect.any(String) })
    expect(await h.call('ask.register', params)).toEqual(first)
    expect(h.askDb.listPending()).toMatchObject([
      { request_id: 'agent-question', worktree_id: 'project-b-worktree' }
    ])
  })
})

describe('host-owned gates bypass public ask registration', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
  })
  afterEach(() => harness.cleanup())

  it.each<[string, Partial<RpcContext>]>([
    ['desktop IPC', { caller: { kind: 'desktop' } }],
    [
      'desktop runtime transport',
      {
        caller: { kind: 'desktop' },
        clientKind: 'runtime',
        clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
      }
    ],
    [
      'paired phone',
      {
        caller: { kind: 'paired-device', deviceId: 'phone' },
        clientKind: 'mobile',
        clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
      }
    ]
  ])('keeps genuine approval and floor holds answerable through %s', async (_name, context) => {
    const gate = new ApprovalGate({ readPolicy: () => ({}), registry: () => h.registry })
    const approval = gate.require(
      'workspace-delete',
      { kind: 'script', label: 'Script' },
      'delete the workspace',
      [],
      { worktreeId: 'project-b-worktree' }
    )
    const [approvalRow] = h.askDb.listPending()
    expect(approvalRow.request_id).toMatch(/^approval-/)
    expect(
      await h.call(
        'ask.answer',
        { askId: approvalRow.ask_id, answers: { approve: { value: true, source: 'input' } } },
        context
      )
    ).toEqual({ committed: true })
    await expect(approval).resolves.toBe('approved')

    for (const verified of [undefined, { display: ['Exact action: delete the workspace'] }]) {
      const floor = holdForYou(h.registry, {
        sessionId: 'avatar-session',
        reasons: ['destructive'],
        summary: 'delete the workspace',
        commands: [],
        prompts: [],
        originalText: null,
        worktreeId: 'project-b-worktree',
        verified
      })
      const [floorRow] = h.askDb.listPending()
      expect(floorRow.request_id).toMatch(/^avatar-floor-/)
      expect(
        await h.call(
          'ask.answer',
          { askId: floorRow.ask_id, answers: { allow: { value: true, source: 'input' } } },
          context
        )
      ).toEqual({ committed: true })
      await expect(floor).resolves.toBe('approved')
    }
  })
})
