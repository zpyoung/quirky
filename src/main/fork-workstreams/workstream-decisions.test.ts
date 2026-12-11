import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DECISION_BATCH_WINDOW_MS,
  DECISION_REQUEST_ID_PREFIX
} from '../../shared/fork-workstreams/workstream-decision-types'
import { decisionRequestId } from './workstream-decision-asks'
import { getWorkstreamDecisions, setWorkstreamDecisions } from './workstream-decisions'
import {
  AS_LIAISON,
  AS_ORCHESTRATOR,
  AS_USER,
  LIAISON,
  NOW,
  OPTIONS,
  ORCHESTRATOR,
  createDecisionTestEnv,
  flush,
  liaisonIn,
  paneKey,
  workstream,
  type DecisionTestEnv
} from './workstream-decision-test-harness'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import { composeWorktreeId } from '../../shared/worktree/id'
import { createWorkstreamAvatarRuleSource } from '../avatar/avatar-liaison-rules'
import {
  setPairedWorkstreamAvatarRuleSource,
  setWorkstreamAvatarRuleSource
} from './workstream-avatar-rules'
import type { WorkstreamCaller } from './workstream-escalation-port'

describe('WorkstreamDecisions', () => {
  let env: DecisionTestEnv

  beforeEach(async () => {
    env = await createDecisionTestEnv()
  })

  afterEach(() => {
    env.teardown()
  })

  describe('request', () => {
    it('files an awaiting-liaison decision, signals the liaison, and returns at once', async () => {
      const decision = await env.request()

      expect(decision).toMatchObject({
        number: 1,
        state: 'awaiting-liaison',
        floor: null,
        askId: null,
        refs: { todoIds: [], workerSessionIds: [] },
        source: { kind: 'orchestrator', workerSessionId: null, requestId: null }
      })
      expect(decision.id).toMatch(/^dec_/)
      expect(env.store.activity.map((entry) => entry.kind)).toEqual(['decision-requested'])
      expect(env.signals).toHaveLength(1)
      expect(env.signals[0]).toMatchObject({
        target: 'liaison',
        signal: {
          kind: 'decision-requested',
          subject: decision.id,
          envelope: { threadId: decision.id }
        }
      })
      expect(env.registry.asks).toEqual([])
      expect(env.notices).toEqual([])
    })

    it('numbers decisions per workstream and never reuses a number', async () => {
      const first = await env.request('one')
      const second = await env.request('two')

      expect([first.number, second.number]).toEqual([1, 2])
    })

    it('records a worker escalation source and returns the same decision for a replay', async () => {
      const params = {
        question: 'tax-ui wants decimal.js',
        options: OPTIONS,
        workerSessionId: 'worker_1',
        requestId: 'req-1'
      }
      const { decision: first } = await env.decisions.request(params, AS_ORCHESTRATOR)
      const { decision: second } = await env.decisions.request(params, AS_ORCHESTRATOR)

      expect(first.source).toEqual({
        kind: 'worker-escalation',
        workerSessionId: 'worker_1',
        requestId: 'req-1'
      })
      expect(second.id).toBe(first.id)
      expect(env.store.decisions).toHaveLength(1)
    })

    it('does not signal a liaison that is still starting, and signals it once running', async () => {
      env.store = workstream({ liaison: liaisonIn('starting') })
      const decision = await env.request()
      expect(env.signals).toEqual([])
      expect(decision.state).toBe('awaiting-liaison')

      env.store.liaison = liaisonIn('running')
      await env.decisions.onLiaisonRunning('ws1')

      expect(env.signals.map((entry) => entry.signal.subject)).toEqual([decision.id])
    })

    it('sends a floor decision straight to the user on the liaison pane, in a batch (SC-4)', async () => {
      const decision = await env.request('Drop the old API?', { floor: 'irreversible' })

      expect(decision).toMatchObject({ state: 'waiting-on-you', floor: 'irreversible' })
      expect(decision.askId).not.toBeNull()
      expect(env.registry.asks[0]).toMatchObject({
        requestId: `${DECISION_REQUEST_ID_PREFIX}:ws1:${decision.id}`,
        paneKey: paneKey(LIAISON)
      })
      expect(env.signals).toEqual([])
      expect(env.notices).toEqual([])
      expect(decision.batchId).not.toBeNull()
    })

    it('goes straight to the orchestrator pane with its own notification when the liaison is stopped', async () => {
      env.store = workstream({ liaison: liaisonIn('stopped') })
      const decision = await env.request()

      expect(decision.state).toBe('waiting-on-you')
      expect(decision.batchId).toBeNull()
      expect(env.registry.asks[0]).toMatchObject({ paneKey: paneKey(ORCHESTRATOR) })
      expect(env.notices).toEqual([
        expect.objectContaining({
          notificationId: `ask-pending-${decision.askId}`,
          body: 'Add decimal.js?',
          paneKey: paneKey(ORCHESTRATOR),
          surface: 'agent-session'
        })
      ])
    })

    it('falls back the same way when the liaison is disabled', async () => {
      env.store = workstream({ settings: { workerCap: 4, defaultWorkerAgent: null } })
      const decision = await env.request()

      expect(decision.state).toBe('waiting-on-you')
      expect(env.registry.asks[0]).toMatchObject({ paneKey: paneKey(ORCHESTRATOR) })
      expect(env.notices).toHaveLength(1)
    })

    it('registers a text ask when there are no options', async () => {
      env.store = workstream({ liaison: null })
      await env.decisions.request(
        { question: 'What should the label say?', options: [] },
        AS_ORCHESTRATOR
      )

      expect(env.registry.asks[0]?.spec.questions[0]).toMatchObject({ type: 'text' })
    })
  })

  describe('settle', () => {
    it('settles on a user answer as a precedent, without a notification (SC-3)', async () => {
      const precedent = await env.userAnswered()
      env.signals.length = 0
      env.notices.length = 0
      const asked = await env.request('Add decimal.js to the cart package too?')
      env.signals.length = 0

      const { decision } = await env.decisions.settle(
        { decisionId: asked.id, optionId: 'helper', precedentId: precedent.id },
        AS_LIAISON
      )

      expect(decision).toMatchObject({
        state: 'settled',
        settlement: { by: 'liaison', precedentId: precedent.id, optionId: 'helper' }
      })
      expect(env.notices).toEqual([])
      expect(env.signals).toHaveLength(1)
      expect(env.signals[0]).toMatchObject({
        target: 'orchestrator',
        signal: { kind: 'decision-answered', by: 'liaison', answer: { optionId: 'helper' } }
      })
      expect(env.store.activity.map((entry) => entry.kind)).toContain('decision-settled')
    })

    it('refuses a floor decision (SC-4)', async () => {
      const decision = await env.request('Drop the old API?', { floor: 'scope-change' })

      await expect(
        env.decisions.settle({ decisionId: decision.id, text: 'yes', precedentId: 'x' }, AS_LIAISON)
      ).rejects.toMatchObject({ reason: 'decision_on_floor' })
      expect(env.byId(decision.id).state).toBe('waiting-on-you')
    })

    it('refuses a precedent that a liaison settled, a retired one, and an unknown id (SC-4)', async () => {
      const precedent = await env.userAnswered()
      const first = await env.request('first')
      await env.decisions.settle(
        { decisionId: first.id, optionId: 'helper', precedentId: precedent.id },
        AS_LIAISON
      )
      const second = await env.request('second')

      for (const precedentId of [first.id, 'rule_missing', second.id]) {
        await expect(
          env.decisions.settle(
            { decisionId: second.id, optionId: 'helper', precedentId },
            AS_LIAISON
          )
        ).rejects.toMatchObject({ reason: 'precedent_not_allowed' })
      }

      env.store.decisions = env.store.decisions?.map((decision) =>
        decision.id === precedent.id ? { ...decision, retired: true } : decision
      )
      await expect(
        env.decisions.settle(
          { decisionId: second.id, optionId: 'helper', precedentId: precedent.id },
          AS_LIAISON
        )
      ).rejects.toMatchObject({ reason: 'precedent_not_allowed' })
      expect(env.byId(second.id).state).toBe('awaiting-liaison')
    })

    it('refuses a decision that is not awaiting the liaison, and an unknown one', async () => {
      const precedent = await env.userAnswered()

      await expect(
        env.decisions.settle({ decisionId: precedent.id, text: 'x', precedentId: 'y' }, AS_LIAISON)
      ).rejects.toMatchObject({ reason: 'decision_state', data: { state: 'settled' } })
      await expect(
        env.decisions.settle({ decisionId: 'dec_nope', text: 'x', precedentId: 'y' }, AS_LIAISON)
      ).rejects.toMatchObject({ reason: 'decision_not_found' })
    })
  })

  describe('pass and batches', () => {
    it('puts two passed decisions in one window into one notification (SC-1)', async () => {
      const first = await env.request('first')
      const second = await env.request('second')

      await env.decisions.pass({ decisionId: first.id, question: 'First, reworded' }, AS_LIAISON)
      await env.decisions.pass({ decisionId: second.id }, AS_LIAISON)
      expect(env.notices).toEqual([])
      expect(env.timers.filter((timer) => !timer.cancelled)).toHaveLength(1)
      expect(env.timers[0]?.ms).toBe(DECISION_BATCH_WINDOW_MS)

      env.fireTimers()
      await flush()

      expect(env.notices).toHaveLength(1)
      expect(env.notices[0]).toMatchObject({
        title: '2 decisions need you',
        notificationId: `workstream-decisions:ws1:${env.byId(first.id).batchId}`,
        worktreeId: 'folder:home1',
        workstream: { workstreamId: 'ws1', hostId: 'local' }
      })
      expect(env.notices[0]).not.toHaveProperty('surface')
      expect(env.byId(first.id).sentAt).not.toBeNull()
      expect(env.byId(first.id).batchId).toBe(env.byId(second.id).batchId)
      expect(env.byId(first.id).presented?.question).toBe('First, reworded')
      expect(env.registry.asks.map((ask) => ask.paneKey)).toEqual([
        paneKey(LIAISON),
        paneKey(LIAISON)
      ])
      expect(env.registry.asks[0]?.spec.questions[0]).toMatchObject({ question: 'First, reworded' })
    })

    it('sends a batch at once when nothing in the workstream can move (SC-2)', async () => {
      env.canMove = false
      const asked = await env.request()

      await env.decisions.pass({ decisionId: asked.id }, AS_LIAISON)

      expect(env.notices).toHaveLength(1)
      expect(env.notices[0]?.title).toBe('1 decision needs you')
      expect(env.byId(asked.id).sentAt).not.toBeNull()
      expect(env.timers.every((timer) => timer.cancelled)).toBe(true)
    })

    it('opens the next batch for a decision that arrives after the send', async () => {
      const first = await env.request('first')
      await env.decisions.pass({ decisionId: first.id }, AS_LIAISON)
      env.fireTimers()
      await flush()
      const second = await env.request('second')
      await env.decisions.pass({ decisionId: second.id }, AS_LIAISON)
      env.fireTimers()
      await flush()

      expect(env.notices).toHaveLength(2)
      expect(env.byId(second.id).batchId).not.toBe(env.byId(first.id).batchId)
    })

    it('dismisses the batch notification only when its last decision settles', async () => {
      const first = await env.request('first')
      const second = await env.request('second')
      await env.decisions.pass({ decisionId: first.id }, AS_LIAISON)
      await env.decisions.pass({ decisionId: second.id }, AS_LIAISON)
      env.fireTimers()
      await flush()
      const notificationId = env.notices[0]?.notificationId

      await env.decisions.answer({ id: 'ws1', decisionId: first.id, optionId: 'helper' }, AS_USER)
      expect(env.dismissed).toEqual([])
      await env.decisions.answer({ id: 'ws1', decisionId: second.id, optionId: 'allow' }, AS_USER)

      expect(env.dismissed).toEqual([notificationId])
    })

    it('keeps the one live ask when two identical passes race', async () => {
      const asked = await env.request()

      const results = await Promise.allSettled([
        env.decisions.pass({ decisionId: asked.id }, AS_LIAISON),
        env.decisions.pass({ decisionId: asked.id }, AS_LIAISON)
      ])

      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { reason: 'decision_state' }
      })
      expect(env.byId(asked.id).state).toBe('waiting-on-you')
      expect(env.registry.live().map((ask) => ask.askId)).toEqual([env.byId(asked.id).askId])
    })

    it('refuses to pass a decision that is not awaiting the liaison', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })

      await expect(env.decisions.pass({ decisionId: asked.id }, AS_LIAISON)).rejects.toMatchObject({
        reason: 'decision_state',
        data: { state: 'waiting-on-you' }
      })
    })
  })

  describe('answer', () => {
    it('settles only through the ask event, and wakes the orchestrator and the liaison', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      env.signals.length = 0

      const { decision } = await env.decisions.answer(
        { id: 'ws1', decisionId: asked.id, optionId: 'allow' },
        AS_USER
      )

      expect(env.registry.answered).toEqual([
        {
          askId: asked.askId,
          answers: { answer: { value: 'allow', label: 'Allow decimal.js', source: 'option' } }
        }
      ])
      expect(decision).toMatchObject({
        state: 'settled',
        askId: null,
        settlement: { by: 'user', optionId: 'allow', reopened: false }
      })
      expect(
        env.signals.map((entry) => [entry.target, entry.signal.kind, entry.signal.by])
      ).toEqual([
        ['orchestrator', 'decision-answered', 'user'],
        ['liaison', 'decision-answered', 'user']
      ])
    })

    it('settles an answer given on another surface through the same listener', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      const ask = env.registry.live()[0]

      env.registry.answer(
        ask?.askId ?? '',
        { answer: { value: 'typed reply', source: 'other' } },
        []
      )
      await flush()

      expect(env.byId(asked.id)).toMatchObject({
        state: 'settled',
        settlement: { by: 'user', text: 'typed reply', optionId: null }
      })
    })

    it('leaves the decision waiting, with no ask, when the ask is declined', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })

      env.registry.decline(asked.askId ?? '')
      await flush()

      expect(env.byId(asked.id)).toMatchObject({ state: 'waiting-on-you', askId: null })
      expect(env.signals).toEqual([])
    })

    it('settles a waiting decision whose ask is gone directly', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      env.registry.decline(asked.askId ?? '')
      await flush()

      const { decision } = await env.decisions.answer(
        { id: 'ws1', decisionId: asked.id, text: 'go ahead' },
        AS_USER
      )

      expect(decision.settlement).toMatchObject({ by: 'user', text: 'go ahead' })
    })

    it('refuses a decision that is not waiting, and an answer that names no option', async () => {
      const asked = await env.request()
      await expect(
        env.decisions.answer({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, AS_USER)
      ).rejects.toMatchObject({ reason: 'decision_state', data: { state: 'awaiting-liaison' } })

      const floored = await env.request('Drop it?', { floor: 'irreversible' })
      await expect(
        env.decisions.answer({ id: 'ws1', decisionId: floored.id }, AS_USER)
      ).rejects.toMatchObject({ reason: 'invalid_argument' })
      await expect(
        env.decisions.answer({ id: 'ws1', decisionId: floored.id, optionId: 'nope' }, AS_USER)
      ).rejects.toMatchObject({ reason: 'invalid_argument' })
      expect(env.byId(floored.id).state).toBe('waiting-on-you')
    })

    it('reports a settlement that could not be saved, and settles when the answer is retried', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      env.failMutations = 1

      await expect(
        env.decisions.answer({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, AS_USER)
      ).rejects.toThrow('disk full')

      expect(env.registry.live()).toEqual([])
      expect(env.byId(asked.id).state).toBe('waiting-on-you')

      const { decision } = await env.decisions.answer(
        { id: 'ws1', decisionId: asked.id, optionId: 'helper' },
        AS_USER
      )

      expect(decision).toMatchObject({ state: 'settled', settlement: { by: 'user' } })
    })

    it('dismisses the per-ask notification in the fallback', async () => {
      env.store = workstream({ liaison: null })
      const asked = await env.request()

      await env.decisions.answer({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, AS_USER)

      expect(env.dismissed).toEqual([`ask-pending-${asked.askId}`])
    })
  })

  describe('reopen', () => {
    it('keeps the old settlement, retires the cited precedent, and corrects the orchestrator (SC-5)', async () => {
      const precedent = await env.userAnswered()
      const asked = await env.request('another')
      await env.decisions.settle(
        { decisionId: asked.id, optionId: 'helper', precedentId: precedent.id },
        AS_LIAISON
      )
      env.signals.length = 0

      const { decision } = await env.decisions.reopen(
        { id: 'ws1', decisionId: asked.id, optionId: 'allow' },
        AS_USER
      )

      expect(decision.settlement).toMatchObject({ by: 'user', reopened: true, optionId: 'allow' })
      expect(decision.history).toHaveLength(1)
      expect(decision.history[0]).toMatchObject({ by: 'liaison', precedentId: precedent.id })
      expect(env.byId(precedent.id).retired).toBe(true)
      expect(env.signals).toEqual([
        expect.objectContaining({
          target: 'orchestrator',
          signal: expect.objectContaining({ kind: 'decision-corrected', subject: asked.id })
        })
      ])
      expect(env.store.activity.map((entry) => entry.kind)).toContain('decision-reopened')

      const later = await env.request('later')
      await expect(
        env.decisions.settle(
          { decisionId: later.id, optionId: 'helper', precedentId: precedent.id },
          AS_LIAISON
        )
      ).rejects.toMatchObject({ reason: 'precedent_not_allowed' })
    })

    it('retires a standing rule that the replaced settlement cited', async () => {
      const { rule } = await env.decisions.addRule({ text: 'Prefer small helpers' }, AS_USER)
      const asked = await env.request()
      await env.decisions.settle(
        { decisionId: asked.id, optionId: 'helper', precedentId: rule.id },
        AS_LIAISON
      )

      await env.decisions.reopen({ id: 'ws1', decisionId: asked.id, optionId: 'allow' }, AS_USER)

      expect(env.store.rules?.[0]?.removedAt).not.toBeNull()
    })

    it('refuses a decision that is not settled', async () => {
      const asked = await env.request()

      await expect(
        env.decisions.reopen({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, AS_USER)
      ).rejects.toMatchObject({ reason: 'decision_state', data: { state: 'awaiting-liaison' } })
    })
  })

  describe('rules', () => {
    it('lets the liaison add a rule without signalling itself (SC-6)', async () => {
      const { rule } = await env.decisions.addRule(
        { text: 'Never add a production dependency' },
        AS_LIAISON
      )

      expect(rule).toMatchObject({ createdBy: 'liaison', removedAt: null, fromDecisionId: null })
      expect(rule.id).toMatch(/^rule_/)
      expect(env.signals).toEqual([])
      expect(env.store.activity.map((entry) => entry.kind)).toEqual(['rule-changed'])
    })

    it('signals the liaison when the user adds or removes a rule', async () => {
      const precedent = await env.userAnswered()
      env.signals.length = 0

      const { rule } = await env.decisions.addRule(
        { text: 'Prefer small helpers', fromDecisionId: precedent.id },
        AS_USER
      )
      await env.decisions.removeRule({ ruleId: rule.id }, AS_USER)

      expect(rule).toMatchObject({ createdBy: 'user', fromDecisionId: precedent.id })
      expect(env.signals.map((entry) => [entry.target, entry.signal.kind])).toEqual([
        ['liaison', 'rule-changed'],
        ['liaison', 'rule-changed']
      ])
    })

    it('marks a removed rule instead of deleting it, and stops it serving as a precedent', async () => {
      const { rule } = await env.decisions.addRule({ text: 'Prefer small helpers' }, AS_USER)
      const asked = await env.request()
      await env.decisions.removeRule({ ruleId: rule.id }, AS_LIAISON)

      expect(env.store.rules).toHaveLength(1)
      expect(env.store.rules?.[0]?.removedAt).not.toBeNull()
      await expect(
        env.decisions.settle(
          { decisionId: asked.id, optionId: 'helper', precedentId: rule.id },
          AS_LIAISON
        )
      ).rejects.toMatchObject({ reason: 'precedent_not_allowed' })
    })

    it('refuses an unknown rule and an unknown source decision', async () => {
      await expect(
        env.decisions.removeRule({ ruleId: 'rule_nope' }, AS_USER)
      ).rejects.toMatchObject({
        reason: 'rule_not_found'
      })
      await expect(
        env.decisions.addRule({ text: 'x', fromDecisionId: 'dec_nope' }, AS_USER)
      ).rejects.toMatchObject({ reason: 'decision_not_found' })
      expect(env.store.rules).toEqual([])
    })
  })

  describe('list', () => {
    it('lists for any caller and filters by state', async () => {
      await env.userAnswered()
      await env.request('open one')

      expect((await env.decisions.list({}, AS_ORCHESTRATOR)).decisions).toHaveLength(2)
      const filtered = await env.decisions.list({ state: 'awaiting-liaison' }, AS_LIAISON)
      expect(filtered.decisions.map((d) => d.question)).toEqual(['open one'])
      expect((await env.decisions.list({}, AS_USER)).rules).toEqual([])
    })
  })

  describe('avatar rules', () => {
    function avatarRule(id: string, overrides: Partial<AvatarRule> = {}): AvatarRule {
      return {
        id,
        text: `Rule ${id}`,
        kind: 'judgment',
        action: null,
        scope: { kind: 'project', id: 'proj_1' },
        coversKinds: ['workstream-decision'],
        state: 'active',
        createdBy: 'avatar',
        createdAt: 1,
        confirmedAt: 2,
        removedAt: null,
        ...overrides
      }
    }

    beforeEach(() => {
      // the source reads the project through the one repo the members share
      env.store.members = [
        {
          hostId: 'local',
          workspaceKey: `worktree:${composeWorktreeId('repo_1', '/src/acme')}`,
          ownership: 'owned',
          repoIdentity: null,
          branch: null,
          addedAt: new Date(NOW).toISOString(),
          addedBy: 'orchestrator'
        }
      ]
      setWorkstreamAvatarRuleSource(
        createWorkstreamAvatarRuleSource({
          activeRules: () => [
            avatarRule('arule_confirmed'),
            avatarRule('arule_proposed', { state: 'proposed', confirmedAt: null }),
            avatarRule('arule_refuse', {
              kind: 'action',
              action: { verb: 'worktree.rm', effect: 'refuse' },
              coversKinds: null
            }),
            avatarRule('arule_other_repo', { scope: { kind: 'repo', id: 'repo_2' } })
          ],
          listProjects: () => [{ id: 'proj_1', sourceRepoIds: ['repo_1'] }]
        })
      )
    })

    afterEach(() => {
      setWorkstreamAvatarRuleSource(null)
    })

    it('settles on a confirmed avatar rule scoped to the workstream project', async () => {
      const asked = await env.request()

      const { decision } = await env.decisions.settle(
        { decisionId: asked.id, optionId: 'helper', precedentId: 'arule_confirmed' },
        AS_LIAISON
      )

      expect(decision.settlement).toMatchObject({ by: 'liaison', precedentId: 'arule_confirmed' })
    })

    it('refuses an unconfirmed, narrowing or out-of-scope avatar rule as precedent', async () => {
      const asked = await env.request()

      for (const precedentId of ['arule_proposed', 'arule_refuse', 'arule_other_repo']) {
        await expect(
          env.decisions.settle(
            { decisionId: asked.id, optionId: 'helper', precedentId },
            AS_LIAISON
          )
        ).rejects.toMatchObject({ reason: 'precedent_not_allowed' })
      }
      expect(env.byId(asked.id).state).toBe('awaiting-liaison')
    })

    it('lists only the rules that guide the liaison, apart from its own', async () => {
      const listed = await env.decisions.list({}, AS_LIAISON)

      expect(listed.rules).toEqual([])
      expect(listed.avatarRules).toEqual([
        {
          id: 'arule_confirmed',
          text: 'Rule arule_confirmed',
          scope: { kind: 'project', id: 'proj_1' }
        }
      ])
    })

    it('leaves avatarRules out where no avatar runs', async () => {
      setWorkstreamAvatarRuleSource(null)

      expect(await env.decisions.list({}, AS_LIAISON)).not.toHaveProperty('avatarRules')
    })

    it('reads a fresh paired rule for each decision and refuses a revoked precedent', async () => {
      setWorkstreamAvatarRuleSource(null)
      const rule = avatarRule('arule_paired', {
        scope: { kind: 'global', id: null },
        coversKinds: ['workstream-decision']
      })
      let live = true
      const read = async (): Promise<AvatarRule[]> => (live ? [rule] : [])
      setPairedWorkstreamAvatarRuleSource(read)
      try {
        const first = await env.request('First decision')
        const second = await env.request('Second decision')
        expect((await env.decisions.list({}, AS_LIAISON)).avatarRules).toMatchObject([
          { id: rule.id }
        ])
        await env.decisions.settle(
          { decisionId: first.id, optionId: 'helper', precedentId: rule.id },
          AS_LIAISON
        )
        live = false
        await expect(
          env.decisions.settle(
            { decisionId: second.id, optionId: 'helper', precedentId: rule.id },
            AS_LIAISON
          )
        ).rejects.toMatchObject({ reason: 'precedent_not_allowed' })
        expect(env.byId(second.id).state).toBe('awaiting-liaison')
      } finally {
        setPairedWorkstreamAvatarRuleSource(null)
      }
    })
  })

  describe('callers', () => {
    it('refuses an agent session that runs neither role the user-only methods', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      const unrelated: WorkstreamCaller = { agentSessionId: 'claude_unrelated_1' }

      const calls = [
        () =>
          env.decisions.answer({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, unrelated),
        () =>
          env.decisions.reopen({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, unrelated),
        () => env.decisions.addRule({ text: 'Prefer small helpers' }, unrelated),
        () => env.decisions.removeRule({ ruleId: 'r' }, unrelated)
      ]
      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({
          reason: 'caller_not_allowed',
          data: { role: 'agent' }
        })
      }
      expect(env.byId(asked.id).state).toBe('waiting-on-you')
      expect(env.store.rules).toEqual([])
    })

    it('refuses each method for the wrong role and names the role', async () => {
      const refusals: [string, () => Promise<unknown>, string][] = [
        [
          'request',
          () => env.decisions.request({ question: 'q', options: [] }, AS_LIAISON),
          'liaison'
        ],
        ['request', () => env.decisions.request({ question: 'q', options: [] }, AS_USER), 'user'],
        [
          'settle',
          () =>
            env.decisions.settle({ decisionId: 'd', text: 't', precedentId: 'p' }, AS_ORCHESTRATOR),
          'orchestrator'
        ],
        ['pass', () => env.decisions.pass({ decisionId: 'd' }, AS_USER), 'user'],
        [
          'answer',
          () => env.decisions.answer({ id: 'ws1', decisionId: 'd', text: 't' }, AS_LIAISON),
          'liaison'
        ],
        [
          'reopen',
          () => env.decisions.reopen({ id: 'ws1', decisionId: 'd', text: 't' }, AS_ORCHESTRATOR),
          'orchestrator'
        ],
        ['addRule', () => env.decisions.addRule({ text: 't' }, AS_ORCHESTRATOR), 'orchestrator'],
        [
          'removeRule',
          () => env.decisions.removeRule({ ruleId: 'r' }, AS_ORCHESTRATOR),
          'orchestrator'
        ]
      ]

      for (const [label, call, role] of refusals) {
        await expect(call(), label).rejects.toMatchObject({
          reason: 'caller_not_allowed',
          data: { role }
        })
      }
      expect(env.store.decisions).toEqual([])
      expect(env.store.rules).toEqual([])
    })
  })

  describe('liaison lifecycle', () => {
    it('moves queued decisions to the orchestrator pane when the liaison stops (SC-7)', async () => {
      const queued = await env.request('queued')
      const waiting = await env.request('waiting')
      await env.decisions.pass({ decisionId: waiting.id }, AS_LIAISON)
      const originalAsk = env.byId(waiting.id).askId
      env.store.liaison = liaisonIn('stopped')

      await env.decisions.onLiaisonStopped('ws1')

      expect(env.byId(queued.id)).toMatchObject({ state: 'waiting-on-you' })
      expect(env.byId(queued.id).askId).not.toBeNull()
      expect(env.byId(waiting.id).askId).not.toBe(originalAsk)
      expect(env.byId(waiting.id).batchId).toBeNull()
      const live = env.registry.live()
      expect(live.map((ask) => ask.paneKey)).toEqual([paneKey(ORCHESTRATOR), paneKey(ORCHESTRATOR)])
      expect(live.map((ask) => ask.requestId).sort()).toEqual(
        [
          decisionRequestId('ws1', queued.id, NOW),
          decisionRequestId('ws1', waiting.id, NOW + 1)
        ].sort()
      )
      expect(env.notices.map((notice) => notice.notificationId).sort()).toEqual(
        [env.byId(queued.id).askId, env.byId(waiting.id).askId]
          .map((id) => `ask-pending-${id}`)
          .sort()
      )
    })

    it('does not settle a decision when its ask is re-anchored, and still answers on the new ask', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      env.store.liaison = liaisonIn('stopped')

      await env.decisions.onLiaisonStopped('ws1')
      await flush()

      expect(env.byId(asked.id).state).toBe('waiting-on-you')
      expect(env.signals).toEqual([])
      expect(env.registry.live()).toEqual([
        expect.objectContaining({
          askId: env.byId(asked.id).askId,
          paneKey: paneKey(ORCHESTRATOR),
          requestId: decisionRequestId('ws1', asked.id, 1)
        })
      ])

      await env.decisions.answer({ id: 'ws1', decisionId: asked.id, optionId: 'helper' }, AS_USER)
      expect(env.byId(asked.id).state).toBe('settled')
    })

    it('gives a live ask to a decision whose earlier ask was declined before the liaison stopped', async () => {
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      env.registry.decline(asked.askId ?? '')
      await flush()
      env.store.liaison = liaisonIn('stopped')

      await env.decisions.onLiaisonStopped('ws1')

      const ask = env.registry.live()[0]
      expect(ask).toMatchObject({ paneKey: paneKey(ORCHESTRATOR) })
      expect(ask?.askId).toBe(env.byId(asked.id).askId)
      expect(ask?.requestId).not.toBe(decisionRequestId('ws1', asked.id))
    })

    it('dismisses the batch notification of re-anchored decisions', async () => {
      env.canMove = false
      const asked = await env.request()
      await env.decisions.pass({ decisionId: asked.id }, AS_LIAISON)
      const batchNotice = env.notices[0]?.notificationId
      env.store.liaison = liaisonIn('stopped')

      await env.decisions.onLiaisonStopped('ws1')

      expect(env.dismissed).toContain(batchNotice)
      expect(env.timers.every((timer) => timer.cancelled)).toBe(true)
    })

    it('moves an ask left on a dead liaison pane to the replacement, and leaves orchestrator asks', async () => {
      const floored = await env.request('Drop it?', { floor: 'irreversible' })
      const firstAsk = env.byId(floored.id).askId
      env.store.liaison = liaisonIn('stopped')
      const onOrchestrator = await env.request('Other?')
      const orchestratorAsk = env.byId(onOrchestrator.id).askId
      env.store.liaison = { ...liaisonIn('running'), agentSessionId: 'claude_liaison_2' }

      await env.decisions.onLiaisonRunning('ws1')
      await flush()

      expect(env.byId(floored.id).askId).not.toBe(firstAsk)
      expect(env.byId(floored.id).batchId).not.toBeNull()
      expect(env.registry.asks.find((ask) => ask.askId === firstAsk)?.status).toBe('unavailable')
      expect(
        env.registry.live().find((ask) => ask.askId === env.byId(floored.id).askId)
      ).toMatchObject({
        paneKey: paneKey('claude_liaison_2'),
        requestId: decisionRequestId('ws1', floored.id, 1)
      })
      expect(env.byId(onOrchestrator.id).askId).toBe(orchestratorAsk)
      expect(env.byId(floored.id).state).toBe('waiting-on-you')

      await env.decisions.onLiaisonRunning('ws1')
      expect(env.registry.live()).toHaveLength(2)
      await env.decisions.answer({ id: 'ws1', decisionId: floored.id, optionId: 'helper' }, AS_USER)
      expect(env.byId(floored.id).state).toBe('settled')
    })

    it('retires the sent batch notice and sends the moved ask in a new batch', async () => {
      env.canMove = false
      const asked = await env.request('Drop it?', { floor: 'irreversible' })
      const sentNotice = env.notices[0]?.notificationId
      env.store.liaison = { ...liaisonIn('running'), agentSessionId: 'claude_liaison_2' }

      await env.decisions.onLiaisonRunning('ws1')

      expect(env.dismissed).toContain(sentNotice)
      expect(env.notices).toHaveLength(2)
      expect(env.notices[1]).toMatchObject({ paneKey: paneKey('claude_liaison_2') })
      expect(env.notices[1]?.notificationId).toBe(
        `workstream-decisions:ws1:${env.byId(asked.id).batchId}`
      )
    })

    it('signals the liaison again for each decision still awaiting it once it runs', async () => {
      const first = await env.request('first')
      const second = await env.request('second')
      await env.decisions.pass({ decisionId: second.id }, AS_LIAISON)
      env.signals.length = 0

      await env.decisions.onLiaisonRunning('ws1')

      expect(env.signals.map((entry) => entry.signal.subject)).toEqual([first.id])
    })
  })

  describe('installation', () => {
    it('refuses with liaison_not_enabled until one is installed', () => {
      let refusal: unknown = null
      try {
        getWorkstreamDecisions()
      } catch (error) {
        refusal = error
      }
      expect(refusal).toMatchObject({ reason: 'liaison_not_enabled' })
      setWorkstreamDecisions(env.decisions)
      expect(getWorkstreamDecisions()).toBe(env.decisions)
    })
  })
})
