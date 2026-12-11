import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AskEnvelope } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import { ASK_NATIVE_CHAT_SURFACE_CLIENT_CAPABILITY } from '../../../../../shared/fork-ask-question-tool/ask-question-capability'
import { nativeChatAskPaneKey } from '../../../../../shared/fork-ask-question-tool/native-chat-ask-pane'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../../../shared/quirky-session-address'
import { DECISION_REQUEST_ID_PREFIX } from '../../../../../shared/fork-workstreams/workstream-decision-types'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import type { RpcCallerIdentity } from '../../rpc-caller-identity'
import { createAskRpcHarness, type AskRpcHarness } from './ask-rpc-test-harness'

const PANE_KEY = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_PANE_KEY = 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ASK_SURFACE_CAPABILITY = 'ask.surface.v1'

function textSpec() {
  return { questions: [{ id: 'q1', type: 'text', question: 'What is your name?' }] }
}

async function registerOnCapablePane(h: AskRpcHarness, requestId = 'req_1') {
  h.setPaneOwner(PANE_KEY, 'term_1')
  h.hasLocalRendererWindow.value = true
  return h.call('ask.register', {
    spec: textSpec(),
    requestId,
    paneKey: PANE_KEY,
    cwd: '/repo'
  }) as Promise<{
    askId: string
  }>
}

describe('ask.* RPC methods', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness

  beforeEach(() => {
    h = harness.setup()
  })
  afterEach(() => harness.cleanup())

  describe('register/wait/answer/cancel round-trips', () => {
    it('registers, waits, and answers; the blocked wait resolves with the answer', async () => {
      const { askId } = await registerOnCapablePane(h)
      expect(askId).toBeTruthy()

      const waitPromise = h.call('ask.wait', { askId, chunkMs: 5000 })
      const answerResult = await h.call('ask.answer', {
        askId,
        answers: { q1: { value: 'Ada', source: 'input' } },
        skipped: []
      })
      expect(answerResult).toEqual({ committed: true })

      const envelope = (await waitPromise) as AskEnvelope
      expect(envelope).toMatchObject({
        status: 'answered',
        askId,
        answers: { q1: { value: 'Ada', source: 'input' } }
      })
    })

    it('cancel resolves the ask declined and a later wait sees the same envelope', async () => {
      const { askId } = await registerOnCapablePane(h)
      const cancelled = (await h.call('ask.cancel', { askId })) as AskEnvelope
      expect(cancelled).toMatchObject({ status: 'declined', askId })

      const resumed = (await h.call('ask.wait', { askId, chunkMs: 1000 })) as AskEnvelope
      expect(resumed).toMatchObject({ status: 'declined', askId })
    })

    it('registers idempotently on requestId: a retried register returns the original askId', async () => {
      const first = await registerOnCapablePane(h, 'req_dup')
      const second = await registerOnCapablePane(h, 'req_dup')
      expect(second.askId).toBe(first.askId)
    })

    it('updatePartial persists the draft and a later snapshot reflects it', async () => {
      const { askId } = await registerOnCapablePane(h)
      const result = await h.call('ask.updatePartial', { askId, partial: { q1: { draft: 'Ad' } } })
      expect(result).toEqual({ ok: true })
      expect(h.askDb.getAsk(askId)?.partial_json).toContain('"draft":"Ad"')
    })
  })

  describe('wait concurrency gate', () => {
    it('answers a wait on an already-resolved ask even while every gate slot is parked', async () => {
      const pending = await Promise.all(
        [1, 2, 3, 4].map((n) => registerOnCapablePane(h, `req_parked_${n}`))
      )
      const resolved = await registerOnCapablePane(h, 'req_resolved')
      await h.call('ask.cancel', { askId: resolved.askId })
      const controller = new AbortController()
      const parked = pending.map(({ askId }) =>
        h.call('ask.wait', { askId, chunkMs: 60_000 }, { signal: controller.signal })
      )

      const envelope = await h.call('ask.wait', { askId: resolved.askId, chunkMs: 1000 })

      expect(envelope).toMatchObject({ status: 'declined', askId: resolved.askId })
      controller.abort()
      await Promise.all(parked)
    })
  })

  describe('abort-signal release', () => {
    it('a mid-chunk abort resolves pending without touching the ask, so a later wait resumes it', async () => {
      const { askId } = await registerOnCapablePane(h)
      const controller = new AbortController()

      const abortedWait = h.call(
        'ask.wait',
        { askId, chunkMs: 60_000 },
        { signal: controller.signal }
      )
      controller.abort()
      const pending = (await abortedWait) as AskEnvelope
      expect(pending).toMatchObject({ status: 'pending', askId })
      expect(h.askDb.getAsk(askId)?.status).toBe('registered')

      const resumedWait = h.call('ask.wait', { askId, chunkMs: 5000 })
      await h.call('ask.answer', {
        askId,
        answers: { q1: { value: 'Ada', source: 'input' } },
        skipped: []
      })
      const answered = (await resumedWait) as AskEnvelope
      expect(answered.status).toBe('answered')
    })
  })

  describe('capability-roster gating (C4)', () => {
    it('a capable roster connection owning the resolved pane registers as a normal ask', async () => {
      h.setPaneOwner(PANE_KEY, 'term_1')
      h.roster.recordConnectionCapabilities('conn_1', [ASK_SURFACE_CAPABILITY])
      h.roster.trackPaneSubscription('conn_1', PANE_KEY)

      const result = (await h.call('ask.register', {
        spec: textSpec(),
        requestId: 'req_cap_1',
        paneKey: PANE_KEY,
        cwd: '/repo',
        sourceSessionId: 'forged-worker'
      })) as { askId?: string }
      expect(result.askId).toBeTruthy()
      expect(h.askDb.getAsk(result.askId as string)?.origin).toBe('cli')
      expect(h.registry.sourceSessionIdFor(result.askId as string)).toBeUndefined()
    })

    it('a capable connection owning only another pane routes to the no-UI path', async () => {
      h.setPaneOwner(PANE_KEY, 'term_1')
      h.roster.recordConnectionCapabilities('conn_1', [ASK_SURFACE_CAPABILITY])
      h.roster.trackPaneSubscription('conn_1', OTHER_PANE_KEY)

      const result = (await h.call('ask.register', {
        spec: textSpec(),
        requestId: 'req_cap_2',
        paneKey: PANE_KEY,
        cwd: '/repo'
      })) as { status?: string; askId?: string }
      // No active orchestration run exists in this fixture, so the no-UI path resolves immediately.
      expect(result.status).toBe('unavailable')
      expect(result.askId).toBeUndefined()
    })

    it('a roster entry removed on disconnect no longer counts as a capable owner', async () => {
      h.setPaneOwner(PANE_KEY, 'term_1')
      h.roster.recordConnectionCapabilities('conn_1', [ASK_SURFACE_CAPABILITY])
      h.roster.trackPaneSubscription('conn_1', PANE_KEY)
      h.roster.forgetConnection('conn_1')

      const result = (await h.call('ask.register', {
        spec: textSpec(),
        requestId: 'req_cap_3',
        paneKey: PANE_KEY,
        cwd: '/repo'
      })) as { status?: string }
      expect(result.status).toBe('unavailable')
    })

    it('the local desktop renderer window is implicitly capable of every local pane', async () => {
      const { askId } = await registerOnCapablePane(h)
      expect(h.askDb.getAsk(askId)?.origin).toBe('cli')
    })
  })

  describe('native chat session callers', () => {
    // a native chat's child carries a session id and no pane identity, so only the dispatcher's
    // resolved session can attribute its ask
    function chatSessionCaller(
      id = 'claude_b1be51e6_793a_4ef0_b4e7_194df4aa7efa'
    ): OrchestrationSessionCaller {
      if (!isQuirkySessionId(id)) {
        throw new Error('fixture id must be a Quirky session id')
      }
      return {
        address: formatQuirkySessionAddress(id),
        terminalHandle: null,
        paneKey: null,
        quirkySessionId: id,
        sessionId: id,
        workspaceId: 'wt_chat'
      }
    }

    function registerFromChat(
      requestId: string,
      caller = chatSessionCaller(),
      paneKey?: string
    ): Promise<unknown> {
      return h.call(
        'ask.register',
        { spec: textSpec(), requestId, cwd: '/repo', sourceSessionId: 'forged-worker', paneKey },
        { orchestrationCaller: caller }
      )
    }

    it('docks the ask despite a live terminal hint and keeps its resolved attribution on retry', async () => {
      h.hasLocalRendererWindow.value = true
      h.setPaneOwner(PANE_KEY, 'term_1')

      const result = await registerFromChat('req_chat_1', chatSessionCaller(), PANE_KEY)

      expect(result).toEqual({ askId: expect.any(String) })
      const askId = typeof result === 'object' && result && 'askId' in result ? result.askId : null
      if (typeof askId !== 'string') {
        throw new Error('expected a registered ask')
      }
      expect(h.askDb.getAsk(askId)).toMatchObject({
        origin: 'cli',
        pane_key: nativeChatAskPaneKey(chatSessionCaller().sessionId),
        worktree_id: 'wt_chat'
      })
      expect(h.registry.sourceSessionIdFor(askId)).toBe(chatSessionCaller().sessionId)

      const other = chatSessionCaller('claude_383fec0d_0d82_4e47_8f61_6de78025052d')
      expect(await registerFromChat('req_chat_1', other)).toEqual({ askId })
      expect(h.registry.sourceSessionIdFor(askId)).toBe(chatSessionCaller().sessionId)
    })

    it('stays unavailable when no desktop window can render the ask', async () => {
      const result = await registerFromChat('req_chat_2')

      expect(result).toEqual({ status: 'unavailable', reason: expect.any(String) })
    })

    it('registers for a phone that shows worktree asks, but not for an older phone', async () => {
      // A legacy phone cannot show native-chat asks inside the workspace.
      h.roster.recordConnectionCapabilities('conn_old_phone', [ASK_SURFACE_CAPABILITY])
      expect(await registerFromChat('req_chat_3')).toMatchObject({ status: 'unavailable' })

      h.roster.recordConnectionCapabilities('conn_phone', [
        ASK_SURFACE_CAPABILITY,
        'ask.worktree-surface.v1'
      ])
      expect(await registerFromChat('req_chat_4')).toEqual({ askId: expect.any(String) })
    })

    it('keeps a paired desktop’s chat asks scoped to the chat lifetime', async () => {
      h.roster.recordConnectionCapabilities('conn_desktop', [
        ASK_NATIVE_CHAT_SURFACE_CLIENT_CAPABILITY
      ])
      const result = await registerFromChat('req_chat_5')
      expect(result).toEqual({ askId: expect.any(String) })
      const askId = typeof result === 'object' && result && 'askId' in result ? result.askId : null
      expect(typeof askId).toBe('string')

      h.runtime.onStructuredSessionTabHidden(chatSessionCaller().sessionId)

      expect(await h.call('ask.wait', { askId })).toMatchObject({ status: 'unavailable' })
    })
  })

  describe('answer validation (C4)', () => {
    it('rejects the whole submission on a domain violation and commits nothing', async () => {
      const { askId } = await registerOnCapablePane(h)
      await expect(
        h.call('ask.answer', {
          askId,
          answers: { q1: { value: 123, source: 'input' } },
          skipped: []
        })
      ).rejects.toThrow()
      expect(h.askDb.getAsk(askId)?.status).toBe('registered')
    })

    it('rejects an answer naming an unknown question id', async () => {
      const { askId } = await registerOnCapablePane(h)
      await expect(
        h.call('ask.answer', {
          askId,
          answers: { nope: { value: 'x', source: 'input' } },
          skipped: ['q1']
        })
      ).rejects.toThrow(/nope/)
    })
  })

  describe('double-answer race', () => {
    it('the first commit wins; a second concurrent answer returns committed: false exactly once', async () => {
      const { askId } = await registerOnCapablePane(h)
      const [first, second] = await Promise.all([
        h.call('ask.answer', {
          askId,
          answers: { q1: { value: 'first', source: 'input' } },
          skipped: []
        }),
        h.call('ask.answer', {
          askId,
          answers: { q1: { value: 'second', source: 'input' } },
          skipped: []
        })
      ])
      const results = [first, second] as { committed: boolean }[]
      const wins = results.filter((result) => result.committed)
      expect(wins).toHaveLength(1)
      expect(results.filter((result) => !result.committed)).toHaveLength(1)
    })
  })

  describe('workstream decision asks', () => {
    const DECISION_REQUEST_ID = `${DECISION_REQUEST_ID_PREFIX}:ws1:dec_1`
    const ANSWER = { q1: { value: 'Ada', source: 'input' } }
    const LOCAL_CLI: RpcCallerIdentity = { kind: 'local-cli' }
    const DESKTOP: RpcCallerIdentity = { kind: 'desktop' }

    async function registerDecisionAsk(): Promise<string> {
      const { askId } = await h.registry.register(
        { questions: [{ id: 'q1', type: 'text', question: 'Drop it?' }] },
        { paneKey: null, worktreeId: null },
        { requestId: DECISION_REQUEST_ID }
      )
      return askId
    }

    it('refuses an answer from an agent or CLI and leaves the ask pending', async () => {
      const askId = await registerDecisionAsk()

      await expect(
        h.call('ask.answer', { askId, answers: ANSWER, skipped: [] }, { caller: LOCAL_CLI })
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'decision_requires_user' })
      await expect(
        h.call('ask.answer', { askId, answers: ANSWER, skipped: [] })
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'decision_requires_user' })

      expect(h.askDb.getAsk(askId)?.status).toBe('registered')
    })

    it('refuses a cancel from an agent or CLI and leaves the ask pending', async () => {
      const askId = await registerDecisionAsk()

      await expect(h.call('ask.cancel', { askId }, { caller: LOCAL_CLI })).rejects.toMatchObject({
        code: 'unauthorized',
        reason: 'decision_requires_user'
      })
      await expect(h.call('ask.cancel', { askId })).rejects.toMatchObject({
        code: 'unauthorized',
        reason: 'decision_requires_user'
      })

      expect(h.askDb.getAsk(askId)?.status).toBe('registered')
    })

    it('accepts a cancel from the desktop app', async () => {
      const askId = await registerDecisionAsk()

      await h.call('ask.cancel', { askId }, { caller: DESKTOP })

      expect(h.askDb.getAsk(askId)?.status).not.toBe('registered')
    })

    it('accepts the answer from the desktop app', async () => {
      const askId = await registerDecisionAsk()

      const result = await h.call(
        'ask.answer',
        { askId, answers: ANSWER, skipped: [] },
        { caller: DESKTOP }
      )

      expect(result).toEqual({ committed: true })
    })
  })
})
