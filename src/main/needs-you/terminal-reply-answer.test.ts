import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import {
  TERMINAL_REPLY_SOURCE_KIND,
  acceptsTerminalReply
} from '../../shared/needs-you/needs-you-types'
import { PermissionSource } from './sources/permission'
import { sourceTestLedger } from './sources/source-test-ledger.test-fixture'
import { answerTerminalQuestion } from './terminal-question-answer'

const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const PTY = 'pty-codex'
const STARTED = Date.UTC(2026, 11, 23, 14)

// the person's three Codex questions from rounds 12 and 14, as Codex ended its turn on them
const GO_AHEAD = {
  message:
    '1. Add a Rename action directly in the saved formations list, with Save and Cancel controls.\n2. Update only the name and test that it persists after reload with every other detail unchanged.\n\n**Do I have your go-ahead to build WRK-23?**',
  title: '**Do I have your go-ahead to build WRK-23?**',
  reply: 'Yes, go ahead and build WRK-23.'
}
const NOTE = {
  message:
    'Where can I post the WRK-21 note? GitHub lists no open issues, Quirky shows no linked issue, and the Mac instructions rule out Linear and Jira. If WRK uses a local project plugin, what’s its key?',
  title:
    'Where can I post the WRK-21 note? GitHub lists no open issues, Quirky shows no linked issue, and the Mac instructions rule out Linear and Jira. If WRK uses a local project plugin, what’s its key?',
  reply: 'Post it as a Quirky issue in workday-runewright.'
}
const SHORTFALL = {
  message:
    '**WRK-16 needs clarification.** Runewright has no tower prices or currency. Each wave limits Spire and Seal slots, and the build panel already shows usage. I marked WRK-16 in progress, linked the worktree, and documented the finding. No code changes or PR yet.\n\n**Suggested change:** Show “Remove 2 Spires and 1 Seal to fit this wave” when over budget. To see the current behavior, try placing two Spires on the first wave, which allows one.\n\nShould I implement the explicit slot shortfall?',
  title: 'Should I implement the explicit slot shortfall?',
  reply: 'Yes, show the shortfall.'
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function finishedCodexRow(message: string): AgentStatusIpcPayload {
  return {
    paneKey: PANE,
    worktreeId: 'repo-1::/work/runewright',
    connectionId: null,
    agentType: 'codex',
    state: 'waiting',
    mainAgent: { state: 'done', stateStartedAt: STARTED },
    stateStartedAt: STARTED,
    receivedAt: STARTED,
    prompt: 'Work on WRK-23',
    lastAssistantMessage: message
  }
}

function setup(message: string, clientKind: 'desktop' | 'mobile' = 'desktop') {
  const { ledger, dispose } = sourceTestLedger(() => STARTED)
  cleanups.push(dispose)
  const state: {
    row: AgentStatusIpcPayload | null
    handle: string
    driver: 'idle' | 'mobile'
    lastInputAt: number | null
    beforeEnter: () => void
  } = {
    row: finishedCodexRow(message),
    handle: 'term_codex',
    driver: 'idle',
    lastInputAt: null,
    beforeEnter: () => {}
  }
  const source = new PermissionSource({
    ledger: () => ledger,
    readHookRow: () => state.row,
    workspaceOfRow: (row) => ({ worktreeId: row.worktreeId ?? '', sshHostId: null }),
    now: () => STARTED
  })
  const item = source.itemFor(PANE)
  if (!item) {
    throw new Error('The finished Codex question did not reach Needs you')
  }
  const writes: string[] = []
  const runtime = {
    agentTransitions: { latestRow: () => state.row },
    getTerminalHandleForPaneKey: () => state.handle,
    resolveLiveLeafForHandle: (handle: string) => (handle === state.handle ? { ptyId: PTY } : null),
    terminalRunFacts: { readLastDrivingInputAt: () => state.lastInputAt },
    getDriver: () => ({ kind: state.driver }),
    getTerminalAgentStatus: async () => ({ isRunningAgent: true, status: 'idle' }),
    beginMobileInputFloor: () => ({ commit: async () => {}, rollback: () => {} }),
    sendTerminalAgentPrompt: vi.fn(
      async (
        handle: string,
        text: string,
        options: { beforeWrite?: (ptyId: string) => Promise<void> | void }
      ) => {
        await options.beforeWrite?.(PTY)
        writes.push(text)
        state.lastInputAt = Date.now()
        state.beforeEnter()
        await options.beforeWrite?.(PTY)
        writes.push('\r')
        return { handle, accepted: true, bytesWritten: text.length + 1 }
      }
    )
  }
  const context = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply path reads only these runtime members.
    runtime: runtime as unknown as Parameters<typeof answerTerminalQuestion>[0]['runtime'],
    clientId: clientKind === 'mobile' ? 'phone-1' : 'desktop-1',
    ...(clientKind === 'mobile' ? { clientKind, pairedDeviceId: 'phone-1' } : {})
  }
  return { item, state, writes, runtime, context }
}

describe('replying to a finished terminal question from Needs you', () => {
  it.each([GO_AHEAD, NOTE, SHORTFALL])(
    'types the reply to "$title" at the Codex prompt and submits it',
    async (question) => {
      const rig = setup(question.message)

      expect(rig.item).toMatchObject({
        kind: 'permission',
        title: question.title,
        answerShape: 'none',
        source: { kind: TERMINAL_REPLY_SOURCE_KIND }
      })
      expect(acceptsTerminalReply(rig.item)).toBe(true)

      await answerTerminalQuestion(rig.context, rig.item, { text: `  ${question.reply}\n` })

      expect(rig.runtime.sendTerminalAgentPrompt).toHaveBeenCalledWith(
        'term_codex',
        question.reply,
        expect.objectContaining({ inputKind: 'driving' })
      )
      expect(rig.writes).toEqual([question.reply, '\r'])
    }
  )

  it('delivers a phone reply under the phone’s input floor', async () => {
    const rig = setup(GO_AHEAD.message, 'mobile')

    await answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })

    expect(rig.writes).toEqual([GO_AHEAD.reply, '\r'])
  })

  it('types nothing once Codex has started another turn', async () => {
    const rig = setup(GO_AHEAD.message)
    rig.state.row = { ...finishedCodexRow(GO_AHEAD.message), state: 'working' }

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')
    expect(rig.writes).toEqual([])
  })

  it('types nothing when Codex now ends on a different question', async () => {
    const rig = setup(GO_AHEAD.message)
    rig.state.row = { ...finishedCodexRow(NOTE.message), stateStartedAt: STARTED + 60_000 }

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')
    expect(rig.writes).toEqual([])
  })

  it('does not press Enter when the question ends between the paste and the submit', async () => {
    const rig = setup(GO_AHEAD.message)
    rig.state.beforeEnter = () => {
      rig.state.row = null
    }

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')
    expect(rig.writes).toEqual([GO_AHEAD.reply])
  })

  it('leaves the terminal alone while you are typing in it or the phone owns it', async () => {
    const typing = setup(GO_AHEAD.message)
    typing.state.lastInputAt = Date.now()
    await expect(
      answerTerminalQuestion(typing.context, typing.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('You just typed in this terminal')

    const phoneOwned = setup(GO_AHEAD.message)
    phoneOwned.state.driver = 'mobile'
    await expect(
      answerTerminalQuestion(phoneOwned.context, phoneOwned.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')

    expect(typing.writes).toEqual([])
    expect(phoneOwned.writes).toEqual([])
  })

  it('refuses a choice id or a blank reply', async () => {
    const rig = setup(GO_AHEAD.message)

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { optionId: 'yes', text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')
    await expect(answerTerminalQuestion(rig.context, rig.item, { text: '   ' })).rejects.toThrow(
      'That question changed'
    )
    expect(rig.writes).toEqual([])
  })

  it('never offers or types a reply into a tool permission', async () => {
    const rig = setup(GO_AHEAD.message)
    rig.state.row = {
      paneKey: PANE,
      worktreeId: 'repo-1::/work/runewright',
      connectionId: null,
      agentType: 'codex',
      state: 'blocked',
      stateStartedAt: STARTED,
      receivedAt: STARTED,
      prompt: 'Work on WRK-23',
      toolName: 'shell',
      toolInput: 'git push --force',
      lastAssistantMessage: GO_AHEAD.message
    }
    const { ledger, dispose } = sourceTestLedger(() => STARTED)
    cleanups.push(dispose)
    const permission = new PermissionSource({
      ledger: () => ledger,
      readHookRow: () => rig.state.row,
      workspaceOfRow: (row) => ({ worktreeId: row.worktreeId ?? '', sshHostId: null }),
      now: () => STARTED
    })
    const approval = permission.itemFor(PANE)
    if (!approval) {
      throw new Error('The tool permission did not reach Needs you')
    }

    expect(approval.source.kind).toBe('terminal-agent')
    expect(acceptsTerminalReply(approval)).toBe(false)
    await expect(answerTerminalQuestion(rig.context, approval, { text: 'yes' })).rejects.toThrow(
      'That question changed'
    )
    expect(rig.writes).toEqual([])
  })
})
