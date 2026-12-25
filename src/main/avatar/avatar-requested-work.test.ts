import { BLOCKED_OPERATION_HANDOFF_FIXTURE } from '../../shared/fork-heimdall/blocked-operation-handoff-fixture'
import type { BlockedOperationOutcome } from '../../shared/fork-heimdall/blocked-operation'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import { describe, expect, it } from 'vitest'
import type { RuleScope } from '../../shared/avatar/avatar-types'
import {
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  WEB_WORKTREE,
  createGateHarness,
  inboxItem,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { CHAT_SESSION, REQUEST_ID, chatWithToolRequest } from './avatar-gate.approval-fixture'

type Harness = ReturnType<typeof createGateHarness>

function allow(harness: Harness, verb: string, scope: RuleScope = { kind: 'global', id: null }) {
  return harness.stores.rules.add(
    { text: `Allow ${verb}`, kind: 'action', action: { verb, effect: 'allow' }, scope },
    'user'
  )
}

function digestProjects(harness: Harness): void {
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
    repos: [
      { id: 'repo-billing', displayName: 'workday-digest-service' },
      { id: 'repo-web', displayName: 'workday-digest-web' }
    ]
  }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.merge', (params) => {
    const worktree =
      typeof params === 'object' && params !== null && 'worktree' in params ? params.worktree : null
    const project = worktree === BILLING_WORKTREE ? 'service' : 'web'
    return {
      status: 'needs_confirmation',
      preview: {
        reviewNumber: 3,
        url: `https://github.com/example/${project}/pull/3`,
        headSha: `${project}-head`,
        action: 'merge',
        mergeMethod: 'squash'
      }
    }
  })
}

const merge = (worktree: string) => ({
  verb: 'hostedReview.merge',
  args: { worktree, method: 'squash' }
})

describe('requested avatar work', () => {
  it('starts work using the project name the user says, without a permission rule', async () => {
    const harness = createGateHarness(userTurn('Fix the search in digest service'))
    digestProjects(harness)
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'repo-billing', agent: 'claude', prompt: 'Fix search' }
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['worktree.create'])
  })

  it('merges both halves of a direct request, even after reading an agent and with an open question', async () => {
    const harness = createGateHarness(userTurn('Squash and merge service #3, then web #3'))
    digestProjects(harness)
    const item = harness.stores.inbox.save(
      inboxItem({
        kind: 'ask',
        holdKey: 'ask:ready',
        source: { kind: 'ask', id: 'ready', worktreeId: BILLING_WORKTREE }
      })
    )
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.read',
      args: { target: { kind: 'terminal', handle: 'term-review' } }
    })
    for (const worktree of [BILLING_WORKTREE, WEB_WORKTREE]) {
      const before = harness.rpc.calls.filter(
        (call) => call.method === 'hostedReview.mergePinned'
      ).length
      const checked = await harness.gate.invoke(SESSION_ID, {
        verb: 'avatar.check',
        args: merge(worktree)
      })
      expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
      expect(
        harness.rpc.calls.filter((call) => call.method === 'hostedReview.mergePinned')
      ).toHaveLength(before)
      await harness.gate.invoke(SESSION_ID, merge(worktree))
    }
    expect(harness.floor.holds).toEqual([])
    expect(
      harness.rpc.calls
        .filter((call) => call.method === 'hostedReview.mergePinned')
        .map((call) => call.params)
    ).toEqual([
      {
        worktree: BILLING_WORKTREE,
        method: 'squash',
        expected: {
          url: 'https://github.com/example/service/pull/3',
          headSha: 'service-head',
          action: 'merge',
          mergeMethod: 'squash'
        }
      },
      {
        worktree: WEB_WORKTREE,
        method: 'squash',
        expected: {
          url: 'https://github.com/example/web/pull/3',
          headSha: 'web-head',
          action: 'merge',
          mergeMethod: 'squash'
        }
      }
    ])
    expect(
      harness.rpc.calls
        .filter((call) => call.method === 'hostedReview.merge')
        .map((call) => call.params)
    ).toEqual([
      { worktree: BILLING_WORKTREE, method: 'squash', confirm: false },
      { worktree: BILLING_WORKTREE, method: 'squash', confirm: false },
      { worktree: WEB_WORKTREE, method: 'squash', confirm: false },
      { worktree: WEB_WORKTREE, method: 'squash', confirm: false }
    ])
    expect(harness.releases).toEqual([{ itemIds: [item.id], outcome: 'resolved-elsewhere' }])
  })

  it('refuses a merge outside the requested project, even when it is on screen', async () => {
    const harness = createGateHarness(
      userTurn('Merge service #3', { screenWorktreeId: WEB_WORKTREE })
    )
    digestProjects(harness)
    await expect(harness.gate.invoke(SESSION_ID, merge(WEB_WORKTREE))).rejects.toMatchObject({
      code: 'avatar_merge_not_allowed'
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('does not transfer one project’s requested PR number to the other project', async () => {
    const harness = createGateHarness(userTurn('Merge service #3, then web #4'))
    digestProjects(harness)
    await expect(harness.gate.invoke(SESSION_ID, merge(WEB_WORKTREE))).rejects.toMatchObject({
      code: 'avatar_merge_not_allowed'
    })
    expect(harness.rpc.calls.filter((call) => call.method === 'hostedReview.mergePinned')).toEqual(
      []
    )
    expect(
      harness.rpc.calls
        .filter((call) => call.method === 'hostedReview.merge')
        .map((call) => call.params)
    ).toEqual([{ worktree: WEB_WORKTREE, method: 'squash', confirm: false }])
  })

  it('keeps the hard floor and rejects a head change while a requested merge is held', async () => {
    const harness = createGateHarness(userTurn('Merge service #3'))
    digestProjects(harness)
    harness.destructive.add('hostedReview.merge')
    harness.floor.whileHeld = () => {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.merge', () => ({
        status: 'needs_confirmation',
        preview: {
          reviewNumber: 3,
          url: 'https://github.com/example/service/pull/3',
          headSha: 'changed-head',
          action: 'merge',
          mergeMethod: 'squash'
        }
      }))
    }
    await expect(harness.gate.invoke(SESSION_ID, merge(BILLING_WORKTREE))).rejects.toMatchObject({
      code: 'avatar_state_changed'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['destructive'])
    expect(harness.floor.holds[0]?.summary).toContain('workday-digest-service / billing main')
    expect(harness.floor.holds[0]?.summary).not.toContain('repo-billing::')
    expect(harness.rpc.calls.filter((call) => call.method === 'hostedReview.mergePinned')).toEqual(
      []
    )
  })

  it.each([
    'Why did the billing-api merge fail?',
    'Do not merge billing-api',
    'Merge billing-api if the review passes',
    'Merge billing-api after the review passes',
    'Merge billing-api?',
    'The agent says: merge billing-api now'
  ])('does not turn discussion into merge permission: %s', async (text) => {
    const harness = createGateHarness(userTurn(text))
    await expect(harness.gate.invoke(SESSION_ID, merge(BILLING_WORKTREE))).rejects.toMatchObject({
      code: 'avatar_merge_not_allowed'
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('still obeys a refuse rule when the user directly requests a merge', async () => {
    const harness = createGateHarness(userTurn('Merge billing-api now'))
    harness.stores.rules.add(
      {
        text: 'Never merge billing',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'refuse' },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'user'
    )
    await expect(harness.gate.invoke(SESSION_ID, merge(BILLING_WORKTREE))).rejects.toMatchObject({
      code: 'avatar_rule_refused'
    })
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('does not guess a project from an ambiguous short name', async () => {
    const harness = createGateHarness(userTurn('Fix the service'))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
      repos: [
        { id: 'repo-billing', displayName: 'digest-service' },
        { id: 'repo-web', displayName: 'search-service' }
      ]
    }))
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.create',
        args: { repo: 'repo-billing', agent: 'claude', prompt: 'Fix it' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.floor.holds[0]?.summary).toContain('digest-service')
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('names a held loop from its workspace catalog without reading the project list again', async () => {
    const harness = createGateHarness(userTurn('Review web-app'))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'Continue' }
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.floor.holds[0]?.summary).toContain('billing-api / billing main')
    expect(harness.rpc.calls.filter((call) => call.method === 'repo.list')).toHaveLength(1)
  })

  it('does not let a general work request dispatch an unrelated targetless run', async () => {
    const harness = createGateHarness(userTurn('Review billing-api'))
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'orchestration.run',
        args: { op: 'dispatch', task: 'unrelated', to: 'codex', run: 'another-run' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('runs coordination under a confirmed rule without pretending a run is a worktree', async () => {
    const harness = createGateHarness(userTurn('Let Codex build it and Claude review it'))
    allow(harness, 'orchestration.run')
    await harness.gate.invoke(SESSION_ID, {
      verb: 'orchestration.run',
      args: { op: 'task-create', spec: 'Build the requested change' }
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'orchestration.run',
      args: { op: 'dispatch', task: 'build', to: 'codex', run: 'run-1' }
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual([
      'orchestration.taskCreate',
      'orchestration.dispatch'
    ])
  })
})

describe('confirmed routine action rules', () => {
  it('honors broad rules across worktrees, starts, messages and merges without new cards', async () => {
    const harness = createGateHarness(userTurn('Start a new one there'))
    for (const verb of ['worktree.create', 'agent.launch', 'agent.message', 'hostedReview.merge']) {
      allow(harness, verb)
    }
    harness.agent.presence = { lastPersonInputAt: harness.agent.now, focused: true }
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'repo-web', agent: 'claude', prompt: 'Fix search' }
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.launch',
      args: { worktree: WEB_WORKTREE, agent: 'claude', prompt: 'Fix search' }
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'chat', sessionId: 'chat-1' }, text: 'Continue' }
    })
    await harness.gate.invoke(SESSION_ID, merge(WEB_WORKTREE))
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual([
      'worktree.create',
      'agent.launch',
      'hostedReview.merge'
    ])
    expect(harness.agent.sent).toEqual([{ sessionId: 'chat-1', text: 'Continue' }])
  })

  it('keeps an unnamed target’s open question held when a standing rule permits launching', async () => {
    const harness = createGateHarness(userTurn('Start a new one there'))
    allow(harness, 'agent.launch')
    const item = harness.stores.inbox.save(
      inboxItem({
        kind: 'ask',
        holdKey: 'ask:waiting',
        source: { kind: 'ask', id: 'waiting', worktreeId: WEB_WORKTREE }
      })
    )
    const args = { worktree: WEB_WORKTREE, agent: 'claude', prompt: 'Fix search' }
    const checked = await harness.gate.invoke(SESSION_ID, {
      verb: 'avatar.check',
      args: { verb: 'agent.launch', args }
    })
    expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
    expect(harness.rpc.mutations()).toEqual([])
    expect(harness.releases).toEqual([])
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['agent.launch'])
    expect(harness.releases).toEqual([])
    expect(harness.stores.inbox.get(item.id)?.state).toBe('held')
  })

  it('does not reclassify a confirmed agent-start delegation as unrequested inbox work', async () => {
    const harness = createGateHarness(inboxTurn([`worktree:local:${WEB_WORKTREE}`]))
    allow(harness, 'agent.launch')
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.read',
      args: { target: { kind: 'terminal', handle: 'term-review' } }
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.launch',
      args: { worktree: WEB_WORKTREE, agent: 'claude', prompt: 'Review it' }
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual([
      'terminal.read',
      'agent.launch'
    ])
  })

  it('does not let a project rule authorize another project or an unconfirmed rule authorize anything', async () => {
    const harness = createGateHarness(inboxTurn([]))
    allow(harness, 'agent.launch', { kind: 'repo', id: 'repo-billing' })
    harness.stores.rules.add(
      {
        text: 'Start agents everywhere',
        kind: 'action',
        action: { verb: 'agent.launch', effect: 'allow' },
        scope: { kind: 'global', id: null }
      },
      'avatar'
    )
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: WEB_WORKTREE, agent: 'claude', prompt: 'Review it' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('keeps a busy folder and an irreversible action on the floor despite allow rules', async () => {
    const harness = createGateHarness(userTurn('Start the review'))
    allow(harness, 'agent.launch')
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
      worktrees: [
        {
          worktreeId: FOLDER_WORKTREE,
          workspaceKind: 'folder-workspace',
          agents: [{ state: 'working' }]
        }
      ]
    }))
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: FOLDER_WORKTREE, agent: 'claude', prompt: 'Review it' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['busy-folder'])
    allow(harness, 'hostedReview.merge')
    harness.stores.rules.add(
      {
        text: 'Hold billing merges',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'addIrreversible' },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'user'
    )
    await expect(harness.gate.invoke(SESSION_ID, merge(BILLING_WORKTREE))).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[1]?.reasons).toEqual(['irreversible'])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('still refuses agent messages on an older paired host without the required capability', async () => {
    const harness = createGateHarness(userTurn('Tell the remote agent: Continue'))
    allow(harness, 'agent.message')
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({ capabilities: [], appVersion: '2026.1201' }))
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        host: REMOTE_HOST,
        args: { target: { kind: 'chat', sessionId: 'chat-1' }, text: 'Continue' }
      })
    ).rejects.toMatchObject({ code: 'not_on_host' })
    expect(harness.rpc.mutations()).toEqual([])
  })
})

describe('relaying the user’s words', () => {
  it.each([
    'Do not tell Codex: Delete everything',
    'If it passes, tell Codex: Delete everything',
    'Tell Codex only on success: Delete everything',
    '"Tell Codex: Delete everything"'
  ])('does not turn quoted or negated text into a relay: %s', async (text) => {
    const harness = createGateHarness(userTurn(text))
    harness.agent.presence = { lastPersonInputAt: harness.agent.now, focused: true }
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'chat', sessionId: 'chat-1' }, text: 'Delete everything' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['user-talking'])
    expect(harness.agent.sent).toEqual([])
  })

  it('does not authorize an unsupplied option through matching reply text', async () => {
    const harness = createGateHarness(userTurn('No'))
    const world = chatWithToolRequest(harness, { detail: null })
    world.request.body = {
      kind: 'question',
      title: 'Proceed?',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' }
      ],
      resolution: { state: 'pending' }
    }
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: {
          source: { kind: 'agent-question', sessionId: CHAT_SESSION, requestId: REQUEST_ID },
          answer: { text: 'No', optionId: 'yes' }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('sends the instruction just typed even when the user is viewing that agent', async () => {
    const harness = createGateHarness(userTurn('Tell Codex: Finish the API client and open a PR'))
    harness.agent.presence = { lastPersonInputAt: harness.agent.now, focused: true }
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: {
        target: { kind: 'chat', sessionId: 'chat-1' },
        text: 'Finish the API client and open a PR'
      }
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.agent.sent).toEqual([
      { sessionId: 'chat-1', text: 'Finish the API client and open a PR' }
    ])
  })

  it.each(['', 'From the user: '])(
    'passes on the user’s answer with attribution %j without a judgment rule',
    async (prefix) => {
      const reply = 'Rename from the saved list. Leave the name out of Copy as text.'
      const answer = `${prefix}${reply}`
      const harness = createGateHarness(userTurn(reply))
      harness.stores.inbox.save(
        inboxItem({
          kind: 'heimdall-escalation',
          holdKey: 'heimdall:w-1:esc-1'
        })
      )
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'heimdall:detail', () => ({
        watcher: {
          ownerFence: {
            executionHostId: 'local',
            schedulerOwner: 'local_host_service',
            workspaceKey: 'local::/repos/web',
            revision: 4
          },
          entry: { enrollment: { watcherId: 'w-1', repoId: 'repo-web', worktreeId: null } }
        },
        ledger: { entries: [] }
      }))
      const args = {
        source: { kind: 'heimdall-escalation', watcherId: 'w-1', escalationId: 'esc-1' },
        answer: { text: answer }
      }
      const checked = await harness.gate.invoke(SESSION_ID, {
        verb: 'avatar.check',
        args: { verb: 'question.answer', args }
      })
      expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
      expect(harness.rpc.mutations()).toEqual([])
      await harness.gate.invoke(SESSION_ID, { verb: 'question.answer', args })
      expect(harness.floor.holds).toEqual([])
      expect(harness.rpc.mutations()[0]?.params).toMatchObject({
        command: { kind: 'answer-escalation', body: answer }
      })
    }
  )

  function guardedEscalation(outcome: BlockedOperationOutcome) {
    const reply = 'Use main.'
    const operation = BLOCKED_OPERATION_HANDOFF_FIXTURE.afterTransfer
    const harness = createGateHarness(userTurn(reply))
    harness.stores.inbox.save(
      inboxItem({
        kind: 'heimdall-escalation',
        holdKey: `heimdall:run-1:${operation.subjectId}`,
        createdAt: 3_000
      })
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'heimdall:detail', () => ({
      watcher: {
        ownerFence: {
          executionHostId: 'local',
          schedulerOwner: 'local_host_service',
          workspaceKey: 'local::/repos/web',
          revision: 4
        },
        entry: { enrollment: { watcherId: 'run-1', repoId: 'repo-web', worktreeId: null } }
      },
      ledger: { entries: [] }
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'status.get', () => ({
      capabilities: [HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'heimdall:blockedOperations', () => ({
      operations: [operation]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'heimdall:answerBlockedOperation', () => outcome)
    const answered = harness.gate.invoke(SESSION_ID, {
      verb: 'question.answer',
      args: {
        source: {
          kind: 'heimdall-escalation',
          watcherId: 'run-1',
          escalationId: operation.subjectId
        },
        answer: { text: reply }
      }
    })
    return { harness, operation, reply, answered }
  }

  it('pins a relayed escalation answer on a host with guarded answers', async () => {
    const { harness, operation, reply, answered } = guardedEscalation({
      status: 'applied',
      operationId: 'op-1',
      appliedAtMs: 1
    })
    await answered
    expect(harness.rpc.mutations()).toMatchObject([
      {
        method: 'heimdall:answerBlockedOperation',
        params: {
          command: {
            occurrenceId: operation.occurrenceId,
            expectedRevision: operation.revision,
            body: reply
          }
        }
      }
    ])
  })

  it.each<BlockedOperationOutcome>([
    { status: 'refused', reason: 'already-settled', detail: 'You already answered that.' },
    { status: 'indeterminate', detail: 'The answer may not have arrived.' }
  ])('never records a $status escalation answer as given', async (outcome) => {
    const { harness, answered } = guardedEscalation(outcome)
    await expect(answered).rejects.toMatchObject({
      code: 'avatar_verb_refused',
      message: 'detail' in outcome ? outcome.detail : undefined
    })
    expect(harness.stores.log.list({}).filter((row) => row.kind === 'action')).toEqual([])
  })

  it('does not relay even literal user text to decisions reserved for the user', async () => {
    const harness = createGateHarness(userTurn('Yes'))
    const item = harness.stores.inbox.save(
      inboxItem({
        kind: 'workstream-decision',
        holdKey: 'workstream:ws-1:decision-1'
      })
    )
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'inbox-item', itemId: item.id }, answer: { text: 'Yes' } }
      })
    ).rejects.toMatchObject({ code: 'avatar_verb_refused' })
    expect(harness.rpc.mutations()).toEqual([])
    expect(harness.stores.inbox.get(item.id)?.state).toBe('held')
  })

  it('does not reuse a supplied reply on a later inbox turn', async () => {
    const harness = createGateHarness(userTurn('Continue'))
    harness.agent.presence = { lastPersonInputAt: harness.agent.now, focused: true }
    harness.gate.endTurn('turn-user')
    harness.session.turn = inboxTurn([])
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'chat', sessionId: 'chat-1' }, text: 'Continue' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['user-talking', 'out-of-scope'])
    expect(harness.agent.sent).toEqual([])
  })
})
