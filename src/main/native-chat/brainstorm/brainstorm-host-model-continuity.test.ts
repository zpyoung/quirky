import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import { StructuredAgentSessionBrainstorms } from './brainstorm-host-model'
import { parseBrainstormEventTurn } from '../../../shared/agent-session-brainstorm/brainstorm-events'
import {
  APPROACHES,
  HAND_OFF,
  QUESTIONS,
  QUESTIONS_ANSWER,
  SESSION,
  SLUG,
  appendRow,
  cleanupHarnesses,
  failureRow,
  harness,
  type FakeJournal,
  type HarnessOptions
} from './brainstorm-host-model.test-support'

afterEach(cleanupHarnesses)

describe('the turn-without-step reminder', () => {
  it('sends one reminder, then marks the brainstorm stalled on a second quiet turn', async () => {
    const h = await harness()
    await h.begin()

    await h.model.onTurnSettled(SESSION, 'turn-1', 'success')
    await h.model.idle()
    expect(h.events('brainstorm-reminder')).toHaveLength(1)
    expect(h.stateItem().stalled).toBeUndefined()

    await h.model.onTurnSettled(SESSION, 'turn-2', 'success')
    await h.model.idle()
    expect(h.events('brainstorm-reminder')).toHaveLength(1)
    expect(h.stateItem().stalled).toBe(true)
  })

  it('clears the stall when the agent posts a step and starts counting again', async () => {
    const h = await harness()
    await h.begin()
    await h.model.onTurnSettled(SESSION, 'turn-1', 'success')
    await h.model.onTurnSettled(SESSION, 'turn-2', 'success')
    expect(h.stateItem().stalled).toBe(true)

    const stepId = await h.post(QUESTIONS)
    expect(h.stateItem().stalled).toBeUndefined()
    await h.model.onTurnSettled(SESSION, 'turn-3', 'success')
    await h.model.idle()
    expect(h.events('brainstorm-reminder')).toHaveLength(1)

    await h.model.ownerAction(SESSION, { kind: 'submit', stepId, answer: QUESTIONS_ANSWER })
    await h.model.onTurnSettled(SESSION, 'turn-4', 'success')
    await h.model.idle()
    expect(h.events('brainstorm-reminder')).toHaveLength(2)
  })

  it('stays quiet while a step is open, and after a cancelled, failed or interrupted turn', async () => {
    const h = await harness()
    await h.begin()
    await h.model.onTurnSettled(SESSION, 'turn-1', 'cancellation')
    await h.model.onTurnSettled(SESSION, 'turn-2', 'failure')
    h.journalFor(SESSION).setNewestTurn({ turnId: 'turn-3', state: 'interrupted' })
    await h.model.onTurnSettled(SESSION, 'turn-3', 'success')
    h.journalFor(SESSION).setNewestTurn(null)
    await h.post(QUESTIONS)
    await h.model.onTurnSettled(SESSION, 'turn-4', 'success')
    await h.model.idle()

    expect(h.events('brainstorm-reminder')).toHaveLength(0)
    expect(h.stateItem().stalled).toBeUndefined()
  })

  it('ignores a chat with no brainstorm', async () => {
    const h = await harness()

    await h.model.onTurnSettled(SESSION, 'turn-1', 'success')

    expect(h.sent).toHaveLength(0)
  })

  it('answers Remind again with a reminder and a fresh stall count', async () => {
    const h = await harness()
    await h.begin()
    await h.model.onTurnSettled(SESSION, 'turn-1', 'success')
    await h.model.onTurnSettled(SESSION, 'turn-2', 'success')

    expect(await h.model.ownerAction(SESSION, { kind: 'remind' })).toEqual({ ok: true })
    await h.model.idle()

    expect(h.events('brainstorm-reminder')).toHaveLength(2)
    expect(h.stateItem().stalled).toBeUndefined()
    await h.model.onTurnSettled(SESSION, 'turn-3', 'success')
    expect(h.stateItem().stalled).toBe(true)
  })

  it('clears the status line when a turn ends', async () => {
    const h = await harness()
    await h.begin()
    await h.model.status(SESSION, { text: 'Researching', interruptible: true })

    await h.model.onTurnSettled(SESSION, 'turn-1', 'success')

    expect(h.stateItem().status).toBeUndefined()
  })

  it('lets the owner continue without the rest of the research, once', async () => {
    const h = await harness()
    await h.begin()
    expect(await h.model.ownerAction(SESSION, { kind: 'continue' })).toEqual({
      ok: false,
      reason: 'not-open'
    })
    await h.model.status(SESSION, { text: 'Researching', interruptible: true })

    expect(await h.model.ownerAction(SESSION, { kind: 'continue' })).toEqual({ ok: true })
    expect(await h.model.ownerAction(SESSION, { kind: 'continue' })).toEqual({
      ok: false,
      reason: 'not-open'
    })
    await h.model.idle()

    expect(h.events('continue')).toHaveLength(1)
  })
})

describe('pause and resume', () => {
  it.each([
    ['usageLimitReached', 'usage-limit'],
    ['providerExited', 'exited'],
    ['providerStartFailed', 'start-failed']
  ] as const)('pauses on %s', async (kind, reason) => {
    const h = await harness()
    await h.begin()
    const journal = h.journalFor(SESSION)

    await appendRow(journal, 'row-1', failureRow(kind, Date.UTC(2026, 10, 30, 18)))
    h.model.observeCommit(SESSION, journal)

    await vi.waitFor(() =>
      expect(h.stateItem().paused).toEqual({
        reason,
        ...(kind === 'usageLimitReached' ? { resetsAt: '2026-11-30T18:00:00.000Z' } : {})
      })
    )
  })

  it('does not pause on a failure it does not stop for, nor on one already in the history', async () => {
    const h = await harness()
    const journal = h.journalFor(SESSION)
    await appendRow(journal, 'old', failureRow('providerExited'))
    await h.begin()
    await appendRow(journal, 'row-2', failureRow('notSignedIn'))
    h.model.observeCommit(SESSION, journal)
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(h.stateItem().paused).toBeUndefined()
  })

  async function pausedBrainstorm(options: HarnessOptions = {}) {
    const h = await harness(options)
    await h.begin()
    const stepId = await h.post(QUESTIONS)
    await h.model.ownerAction(SESSION, {
      kind: 'draft',
      stepId,
      draft: { half: 'typed' }
    })
    const journal = h.journalFor(SESSION)
    await appendRow(journal, 'row-1', failureRow('usageLimitReached'))
    h.model.observeCommit(SESSION, journal)
    await vi.waitFor(() => expect(h.stateItem().paused).toBeDefined())
    return { h, stepId }
  }

  it('resumes in the same chat: restarts the agent, keeps the record and sends the snapshot', async () => {
    const { h, stepId } = await pausedBrainstorm()
    h.sent.length = 0

    expect(await h.model.ownerAction(SESSION, { kind: 'resume' })).toEqual({
      ok: true,
      sessionId: SESSION
    })
    await h.model.idle()

    expect(h.restartAgent).toHaveBeenCalledWith(SESSION)
    expect(h.stateItem().paused).toBeUndefined()
    expect(h.events()).toMatchObject([
      {
        kind: 'brainstorm-resume',
        payload: { snapshot: { stage: 'questions', openStepId: stepId } }
      }
    ])
    expect(await h.model.readDraft(SESSION, stepId)).toEqual({ draft: { half: 'typed' } })
  })

  it('carries the owner current instructions in the resume turn of the same chat', async () => {
    const { h } = await pausedBrainstorm()
    h.sent.length = 0

    await h.model.ownerAction(
      SESSION,
      { kind: 'resume' },
      { instructions: 'Ask about mobile, and keep it short.' }
    )
    await h.model.idle()

    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.text).toContain('"instructions":"Ask about mobile, and keep it short."')
  })

  it('carries the owner current instructions to a fresh agent in a new chat', async () => {
    const { h } = await pausedBrainstorm()

    await h.model.ownerAction(
      SESSION,
      { kind: 'resume', agent: 'codex' },
      { instructions: 'Now ask about desktop.' }
    )

    expect(h.agentLaunch.mock.calls[0]?.[0].prompt).toContain(
      '"instructions":"Now ask about desktop."'
    )
  })

  it('refuses to resume a brainstorm that is not paused', async () => {
    const h = await harness()
    await h.begin()

    expect(await h.model.ownerAction(SESSION, { kind: 'resume' })).toEqual({
      ok: false,
      reason: 'not-open'
    })
    expect(await h.model.ownerAction(SESSION, { kind: 'resume', agent: 'codex' })).toEqual({
      ok: false,
      reason: 'not-open'
    })
  })

  it('resumes with another agent in a new chat that holds the brainstorm and its gate', async () => {
    const { h, stepId } = await pausedBrainstorm()
    h.sent.length = 0

    const resumed = await h.model.ownerAction(SESSION, { kind: 'resume', agent: 'codex' })
    if (!resumed.ok || !resumed.sessionId) {
      throw new Error('resume refused')
    }
    const next = resumed.sessionId

    expect(next).toMatch(/^codex_/)
    expect(h.agentLaunch).toHaveBeenCalledTimes(1)
    const launch = h.agentLaunch.mock.calls[0]?.[0]
    expect(launch).toMatchObject({
      agent: 'codex',
      target: { kind: 'existing', workspaceId: 'repo::workspace' },
      sessionId: next
    })
    expect(parseBrainstormEventTurn(launch?.prompt ?? '')).toMatchObject({
      kind: 'brainstorm-resume',
      payload: { snapshot: { openStepId: stepId } }
    })
    expect(JSON.parse(await readFile(join(h.folder, 'session.json'), 'utf8'))).toMatchObject({
      chatSessionId: next,
      agent: 'codex'
    })
    expect(h.stateItem(next)).toMatchObject({ readOnly: true })
    expect(h.stateItem(next).paused).toBeUndefined()
    expect(h.stepItem(stepId, next).state).toBe('open')
    expect(await h.model.readOnlyGate(next)).toMatchObject({ sessionFolder: h.folder })
    expect(await h.model.readOnlyGate(SESSION)).toBeNull()
    expect(h.sent).toHaveLength(0)
  })

  it('puts the brainstorm back in the first chat when the new agent cannot start', async () => {
    const { h } = await pausedBrainstorm()
    h.agentLaunch.mockRejectedValueOnce(new Error('launch failed'))

    await expect(h.model.ownerAction(SESSION, { kind: 'resume', agent: 'codex' })).rejects.toThrow(
      'launch failed'
    )

    expect(JSON.parse(await readFile(join(h.folder, 'session.json'), 'utf8'))).toMatchObject({
      chatSessionId: SESSION
    })
    expect(await h.model.readOnlyGate(SESSION)).not.toBeNull()
    expect(h.stateItem().paused).toBeDefined()
  })
})

describe('hand-off', () => {
  async function atHandOff(options: HarnessOptions = {}) {
    const h = await harness({ quirk: true, ...options })
    await h.begin()
    await h.model.spec(SESSION, '# Spec')
    const stepId = await h.post(HAND_OFF)
    return { h, stepId }
  }

  it('continues here: lifts read-only, restores the mode and queues one hand-off turn', async () => {
    const { h, stepId } = await atHandOff({ mode: 'accept-edits' })
    h.sent.length = 0

    const handed = await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId,
      answer: { kind: 'hand-off', where: 'here', process: 'sdd' }
    })
    await h.model.idle()

    expect(handed).toEqual({ ok: true })
    expect(h.stateItem()).toMatchObject({
      readOnly: false,
      done: true,
      stage: 'hand-off',
      handedOff: { where: 'here', sessionId: SESSION }
    })
    expect(h.stepItem(stepId).state).toBe('answered')
    expect(h.permissionModes.set).toHaveBeenLastCalledWith(SESSION, 'accept-edits')
    expect(h.events()).toMatchObject([
      {
        kind: 'brainstorm-handoff',
        payload: { where: 'here', process: 'sdd', specPath: join(h.folder, 'logic.md') }
      }
    ])
    expect(h.sent).toHaveLength(1)
    expect(h.agentLaunch).not.toHaveBeenCalled()
    expect(await h.model.readOnlyGate(SESSION)).toBeNull()
  })

  it('starts an agent in a new worktree with the absolute spec path and sends no turn here', async () => {
    const { h, stepId } = await atHandOff()
    h.sent.length = 0

    await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId,
      answer: { kind: 'hand-off', where: 'worktree', process: 'sdd' }
    })
    await h.model.idle()

    expect(h.agentLaunch).toHaveBeenCalledTimes(1)
    const launch = h.agentLaunch.mock.calls[0]?.[0]
    expect(launch).toMatchObject({
      agent: 'claude',
      target: { kind: 'create-worktree', workspaceId: 'repo::workspace' }
    })
    expect(launch?.prompt).toContain(join(h.folder, 'logic.md'))
    expect(launch?.prompt).toContain('quirk:subagent-driven-development')
    expect(h.stateItem()).toMatchObject({
      readOnly: false,
      done: true,
      handedOff: { where: 'worktree', worktreeId: 'repo::new-worktree' }
    })
    const rows = [...h.journalFor(SESSION).items.values()].map((held) => held.body)
    expect(rows).toContainEqual(
      expect.objectContaining({ kind: 'status', text: expect.stringContaining('Handed off') })
    )
    expect(h.sent).toHaveLength(0)
  })

  it('implements from the spec when the agent has no quirk', async () => {
    const { h, stepId } = await atHandOff({ quirk: false })

    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId,
        answer: { kind: 'hand-off', where: 'worktree', process: 'sdd' }
      })
    ).toEqual({ ok: false, reason: 'not-open' })
    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId,
        answer: { kind: 'hand-off', where: 'worktree', process: 'from-spec' }
      })
    ).toEqual({ ok: true })
    expect(h.agentLaunch.mock.calls[0]?.[0].prompt).toContain('Implement from the spec')
  })

  it('refuses a new worktree for a folder workspace and leaves the step open', async () => {
    const { h, stepId } = await atHandOff({ kind: 'folder' })

    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId,
        answer: { kind: 'hand-off', where: 'worktree', process: 'from-spec' }
      })
    ).toEqual({ ok: false, reason: 'not-open' })

    expect(h.agentLaunch).not.toHaveBeenCalled()
    expect(h.stepItem(stepId).state).toBe('open')
    expect(h.stateItem().readOnly).toBe(true)
  })

  it('keeps the step open and the brainstorm read-only when the launch fails', async () => {
    const { h, stepId } = await atHandOff()
    h.agentLaunch.mockRejectedValueOnce(new Error('no worktree'))

    await expect(
      h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId,
        answer: { kind: 'hand-off', where: 'worktree', process: 'sdd' }
      })
    ).rejects.toThrow('no worktree')

    expect(h.stepItem(stepId).state).toBe('open')
    expect(h.stateItem()).toMatchObject({ readOnly: true, done: false })
  })
})

describe('the read-only gate', () => {
  it('names the scratch folder and session folder while read-only, and nothing for other chats', async () => {
    const h = await harness()
    expect(await h.model.readOnlyGate(SESSION)).toBeNull()
    await h.begin()

    expect(await h.model.readOnlyGate(SESSION)).toEqual({
      scratchDir: h.scratch,
      sessionFolder: h.folder
    })
    expect(await h.model.readOnlyGate('unknown_chat')).toBeNull()
  })

  it('answers in the same tick for a held chat whose journal holds no brainstorm', async () => {
    const h = await harness({ heldJournals: true })
    expect(h.model.readOnlyGate(SESSION)).toBeNull()
  })

  it('still reads the brainstorm of a held chat whose journal holds one', async () => {
    const h = await harness({ heldJournals: true })
    await h.begin()
    // a new process has an empty cache, so the journal's state row sends it to the session folder
    const reopened = new StructuredAgentSessionBrainstorms(h.deps)
    const gate = reopened.readOnlyGate(SESSION)
    expect(gate).toBeInstanceOf(Promise)
    await expect(gate).resolves.toMatchObject({ sessionFolder: h.folder })
  })

  it('answers a chat with no workspace in the same tick once it has been read', async () => {
    const h = await harness()
    expect(await h.model.readOnlyGate('unknown_chat')).toBeNull()
    // a promise here would hold the chat's permission prompt back a tick behind the gate
    expect(h.model.readOnlyGate('unknown_chat')).toBeNull()
  })
})

describe('a harness switch during a brainstorm', () => {
  function switchRow(fromAgent: string, toAgent: string): AgentJournalItemBody {
    return {
      kind: 'switch',
      fromAgent,
      toAgent,
      fromSegmentId: 'segment-1',
      toSegmentId: 'segment-2',
      resumed: false,
      permission: null,
      handoff: { state: 'pending' },
      origin: 'switch'
    }
  }

  it('puts a read-only brainstorm that moves to Claude back in Ask', async () => {
    const h = await harness({ agent: 'codex', mode: 'full-access' })
    await h.begin()
    expect(h.permissionModes.set).not.toHaveBeenCalled()
    const journal = h.journalFor(SESSION)
    await appendRow(journal, 'switch-1', switchRow('codex', 'claude'))
    h.model.observeCommit(SESSION, journal)

    await vi.waitFor(() => expect(h.permissionModes.set).toHaveBeenCalledWith(SESSION, 'ask'))
  })

  it('watches project files once a Claude brainstorm moves to Codex', async () => {
    const h = await harness({ agent: 'claude', mode: 'ask' })
    await h.begin()
    const journal = h.journalFor(SESSION)
    await appendRow(journal, 'switch-1', switchRow('claude', 'codex'))
    h.model.observeCommit(SESSION, journal)
    await new Promise((resolve) => setTimeout(resolve, 20))
    await appendRow(journal, 'changes-1', {
      kind: 'turn-changes',
      turnId: 'turn-1',
      source: 'edit-tools',
      files: [{ path: 'src/app.ts', status: 'modified' }]
    })
    h.model.observeCommit(SESSION, journal)

    await vi.waitFor(() =>
      expect(
        [...journal.items.values()].some(
          (held) => held.body.kind === 'status' && held.body.text.includes('src/app.ts')
        )
      ).toBe(true)
    )
  })
})

describe('Codex project-change detection', () => {
  async function codexTurn(agent: string) {
    const h = await harness({ agent })
    await h.begin()
    const journal = h.journalFor(SESSION)
    await appendRow(journal, 'changes-1', {
      kind: 'turn-changes',
      turnId: 'turn-1',
      source: 'edit-tools',
      files: [
        { path: 'src/app.ts', status: 'modified' },
        { path: `.quirky/brainstorms/${SLUG}/logic.md`, status: 'added' },
        { path: join(h.scratch, 'step.json'), status: 'added' }
      ]
    })
    h.model.observeCommit(SESSION, journal)
    return { h, journal }
  }

  function flags(journal: FakeJournal): AgentJournalItemBody[] {
    return [...journal.items.values()]
      .map((held) => held.body)
      .filter(
        (body) =>
          body.kind === 'status' && body.text.includes('changed project files during a read-only')
      )
  }

  it('flags only the paths outside the session folder and the scratch folder', async () => {
    const { journal } = await codexTurn('codex')

    await vi.waitFor(() => expect(flags(journal)).toHaveLength(1))
    expect(flags(journal)[0]).toMatchObject({
      text: expect.stringContaining('Codex changed project files during a read-only brainstorm')
    })
    expect(flags(journal)[0]).toMatchObject({ text: expect.stringContaining('src/app.ts') })
    expect(flags(journal)[0]).not.toMatchObject({ text: expect.stringContaining('logic.md') })
  })

  it('stays quiet for an agent whose edits the gate already refuses', async () => {
    const { h, journal } = await codexTurn('claude')
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(flags(journal)).toHaveLength(0)
    expect(h.stateItem().readOnly).toBe(true)
  })
})

describe('reopening', () => {
  it('finds the brainstorm, its steps and drafts again in a new process', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)
    await h.model.ownerAction(SESSION, { kind: 'draft', stepId, draft: { typed: 1 } })
    await h.model.ownerAction(SESSION, {
      kind: 'comment',
      blockId: `step:${stepId}:columns`,
      text: 'Why?'
    })

    const reopened = new StructuredAgentSessionBrainstorms({ ...h.deps, newId: () => 'abc' })

    expect(await reopened.readOnlyGate(SESSION)).toMatchObject({ sessionFolder: h.folder })
    expect(await reopened.readDraft(SESSION, stepId)).toEqual({ draft: { typed: 1 } })
    expect(await reopened.postStep(SESSION, APPROACHES)).toEqual({ ok: false, reason: 'step-open' })
    expect(
      await reopened.ownerAction(SESSION, { kind: 'submit', stepId, answer: QUESTIONS_ANSWER })
    ).toEqual({ ok: true })
    expect(await reopened.postStep(SESSION, APPROACHES)).toEqual({ ok: true, stepId: '0002' })
    expect(h.stateItem().threads).toHaveLength(1)
  })
})
