import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import {
  TERMINAL_REPLY_SOURCE_KIND,
  acceptsTerminalReply
} from '../../shared/needs-you/needs-you-types'
import { eraseRpcMethods, isStreamingMethod } from '../runtime/rpc/core'
import { NEEDS_YOU_METHODS } from '../runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import { setNeedsYouLedger } from './needs-you-ledger'
import { PermissionSource } from './sources/permission'
import { sourceTestLedger } from './sources/source-test-ledger.test-fixture'
import { answerTerminalQuestion } from './terminal-question-answer'

const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const PTY = 'pty-codex'
const STARTED = Date.UTC(2026, 11, 23, 14)

// the person's Codex questions from rounds 12 and 14 that ended a finished turn
const GO_AHEAD = {
  message:
    '1. Add a Rename action directly in the saved formations list, with Save and Cancel controls.\n2. Update only the name and test that it persists after reload with every other detail unchanged.\n\n**Do I have your go-ahead to build WRK-23?**',
  title: 'Do I have your go-ahead to build WRK-23?',
  reply: 'Yes, go ahead and build WRK-23.'
}
const SHORTFALL = {
  message:
    '**WRK-16 needs clarification.** Runewright has no tower prices or currency. Each wave limits Spire and Seal slots, and the build panel already shows usage. I marked WRK-16 in progress, linked the worktree, and documented the finding. No code changes or PR yet.\n\n**Suggested change:** Show “Remove 2 Spires and 1 Seal to fit this wave” when over budget. To see the current behavior, try placing two Spires on the first wave, which allows one.\n\nShould I implement the explicit slot shortfall?',
  title: 'Should I implement the explicit slot shortfall?',
  reply: 'Yes, show the shortfall.'
}

// codex draws the final message without markdown markers, wrapped under a bullet
function codexScreen(message: string, width = 72): string[] {
  const lines: string[] = []
  for (const paragraph of message.replace(/\*\*/g, '').split('\n')) {
    let line = ''
    for (const word of paragraph.split(' ')) {
      if (line !== '' && line.length + word.length + 1 > width) {
        lines.push(line)
        line = word
      } else {
        line = line === '' ? word : `${line} ${word}`
      }
    }
    lines.push(line)
  }
  return [
    ...lines.map((line, index) => `${index === 0 ? '•' : ' '} ${line}`),
    '',
    '› ',
    '  gpt-6.3-astra low · ~/quirky/workspaces/workday-runewright'
  ]
}

const cleanups: (() => void)[] = []
afterEach(() => {
  setNeedsYouLedger(null)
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
    draft: string | undefined
    screen: string[]
    beforeEnter: () => void
  } = {
    row: finishedCodexRow(message),
    handle: 'term_codex',
    driver: 'idle',
    lastInputAt: null,
    draft: undefined,
    screen: codexScreen(message),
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
  const floor = { commit: vi.fn(async () => {}), rollback: vi.fn() }
  const runtime = {
    agentTransitions: { latestRow: () => state.row },
    getTerminalHandleForPaneKey: () => state.handle,
    resolveLiveLeafForHandle: (handle: string) => (handle === state.handle ? { ptyId: PTY } : null),
    terminalRunFacts: { readLastDrivingInputAt: () => state.lastInputAt },
    getDriver: () => ({ kind: state.driver }),
    getTerminalAgentStatus: async () => ({ isRunningAgent: true, status: 'idle' }),
    beginMobileInputFloor: vi.fn(() => floor),
    readTerminal: async (handle: string) => ({
      handle,
      status: 'running',
      truncated: false,
      nextCursor: null,
      source: 'screen',
      tail: state.screen,
      ...(state.draft === undefined ? {} : { draft: state.draft })
    }),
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
  return { item, state, writes, runtime, context, floor, ledger, source }
}

function answerThroughNeedsYou(rig: ReturnType<typeof setup>, itemId: string, text: string) {
  setNeedsYouLedger(rig.ledger)
  const method = eraseRpcMethods(NEEDS_YOU_METHODS).find(
    (candidate) => candidate.name === 'needsYou.answer'
  )
  if (!method || isStreamingMethod(method)) {
    throw new Error('needsYou.answer is missing')
  }
  return method.handler(method.params?.parse({ itemId, text, surface: 'desktop' }), {
    ...rig.context,
    caller: DESKTOP_RPC_CALLER
  })
}

describe('replying to a finished terminal question from Needs you', () => {
  it.each([GO_AHEAD, SHORTFALL])(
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
    expect(rig.runtime.beginMobileInputFloor).toHaveBeenCalledWith(PTY, 'phone-1')
    expect(rig.floor.commit).toHaveBeenCalledOnce()
  })

  it('gives the phone’s input floor back when the reply is not sent', async () => {
    const rig = setup(GO_AHEAD.message, 'mobile')
    rig.state.beforeEnter = () => {
      rig.state.row = null
    }

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')
    expect(rig.floor.commit).not.toHaveBeenCalled()
    expect(rig.floor.rollback).toHaveBeenCalledOnce()
  })

  it('types nothing over a line someone left unsent at the Codex prompt', async () => {
    const rig = setup(GO_AHEAD.message)
    rig.state.draft = 'Also rename the second formati'

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('There is unsent text in this terminal. Open it to answer.')
    expect(rig.writes).toEqual([])
  })

  it('types nothing into a terminal that shows a different question from the one in Needs you', async () => {
    // another agent posted a Stop hook with this pane key; the terminal's own agent asked SHORTFALL
    const rig = setup(GO_AHEAD.message)
    rig.state.screen = codexScreen(SHORTFALL.message)

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow(
      "Quirky can't find this question on its terminal's screen. Open its terminal to answer it."
    )
    expect(rig.writes).toEqual([])
  })

  it('types nothing when the question in Needs you is an older one the owner already answered', async () => {
    // another agent forged a Stop hook repeating the terminal's earlier question
    const rig = setup('Should I run the tests again?')
    rig.state.screen = [
      '• Should I run the tests again?',
      '',
      '› yes',
      '',
      '• Should I delete the branch?',
      '',
      '› ',
      '  gpt-6.3-astra low · ~/quirky/workspaces/workday-runewright'
    ]

    await expect(answerTerminalQuestion(rig.context, rig.item, { text: 'yes' })).rejects.toThrow(
      "Quirky can't find this question on its terminal's screen."
    )
    expect(rig.writes).toEqual([])
  })

  it('types nothing when the question is pieced together from words elsewhere on screen', async () => {
    const rig = setup('Should I\nkeep\nthe branch?')
    rig.state.screen = [
      '• I can keep the branch for now, or delete it on the remote too.',
      '',
      '  Should I delete the branch?',
      '',
      '› ',
      '  gpt-6.3-astra low · ~/quirky/workspaces/workday-runewright'
    ]

    await expect(answerTerminalQuestion(rig.context, rig.item, { text: 'yes' })).rejects.toThrow(
      "Quirky can't find this question on its terminal's screen."
    )
    expect(rig.writes).toEqual([])
  })

  it('sends the reply when the open composer below the question shows placeholder text', async () => {
    const rig = setup(SHORTFALL.message)
    rig.state.screen = codexScreen(SHORTFALL.message).map((line) =>
      line === '› ' ? '› Explain this codebase' : line
    )

    await answerTerminalQuestion(rig.context, rig.item, { text: SHORTFALL.reply })

    expect(rig.writes).toEqual([SHORTFALL.reply, '\r'])
  })

  it('types nothing when only a forged last line like the prompt marker is on screen', async () => {
    // every codex prompt draws "›", so a question ending on it must not pass on that line alone
    const rig = setup('Want me to run the tests again?\n›')
    rig.state.screen = codexScreen(SHORTFALL.message)

    await expect(answerTerminalQuestion(rig.context, rig.item, { text: 'yes' })).rejects.toThrow(
      "Quirky can't find this question on its terminal's screen."
    )
    expect(rig.writes).toEqual([])
  })

  it('refuses at once when the question has many lines that are only a list marker', async () => {
    // a line of "-" is both question text and an optional list marker, so every split must stay cheap
    const rig = setup(`${Array(40).fill('-').join('\n')}\nShould I open the pull request now?`)
    rig.state.screen = ['-'.repeat(80), '', '› ']

    await expect(answerTerminalQuestion(rig.context, rig.item, { text: 'yes' })).rejects.toThrow(
      "Quirky can't find this question on its terminal's screen."
    )
    expect(rig.writes).toEqual([])
  }, 1000)

  it('refuses at once when the question has many lines that are only a list number', async () => {
    // a digit run is read as a list number from every position, so its scan must stay short
    const rig = setup(`${Array(400).fill('1').join('\n')}\nShould I open the pull request now?`)
    rig.state.screen = [...Array<string>(50).fill('1'.repeat(200)), '', '› ']

    await expect(answerTerminalQuestion(rig.context, rig.item, { text: 'yes' })).rejects.toThrow(
      "Quirky can't find this question on its terminal's screen."
    )
    expect(rig.writes).toEqual([])
  }, 5000)

  it.each([
    [
      'with its address after the label',
      'Should I merge PR #12 (https://github.com/a/b/pull/12) now?'
    ],
    ['as its label alone', 'Should I merge PR #12 now?']
  ])('sends the reply to a question whose web link Codex draws %s', async (_, drawn) => {
    const rig = setup('Should I merge [PR #12](https://github.com/a/b/pull/12) now?')
    rig.state.screen = [`• ${drawn}`, '', '› ']

    await answerTerminalQuestion(rig.context, rig.item, { text: 'Yes, merge it.' })

    expect(rig.writes).toEqual(['Yes, merge it.', '\r'])
  })

  it('sends the reply to a question whose "* " choices Codex draws as "- "', async () => {
    const message = 'Which should I do with the old cache?\n* Keep it\n* Drop it'
    const rig = setup(message)
    rig.state.screen = codexScreen(message.replace(/^\* /gm, '- '))

    await answerTerminalQuestion(rig.context, rig.item, { text: 'Drop it.' })

    expect(rig.writes).toEqual(['Drop it.', '\r'])
  })

  it('sends the reply when the question wraps across narrow terminal lines', async () => {
    const rig = setup(SHORTFALL.message)
    rig.state.screen = codexScreen(SHORTFALL.message, 24)

    await answerTerminalQuestion(rig.context, rig.item, { text: SHORTFALL.reply })

    expect(rig.writes).toEqual([SHORTFALL.reply, '\r'])
  })

  it('keeps Go to terminal when the message is longer than Needs you keeps', () => {
    const long = `${'The build panel already shows usage for every Spire and Seal slot. '.repeat(70)}\n\n${SHORTFALL.title}`
    expect(long.length).toBeGreaterThan(4000)
    const rig = setup(long)

    expect(rig.item.source.kind).toBe('terminal-agent')
    expect(acceptsTerminalReply(rig.item)).toBe(false)
    expect(rig.item.context).toMatch(
      /… [\d,]+ more characters aren't shown here\. Open where this came from to read all of it before you answer\.$/
    )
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
    rig.state.row = { ...finishedCodexRow(SHORTFALL.message), stateStartedAt: STARTED + 60_000 }

    await expect(
      answerTerminalQuestion(rig.context, rig.item, { text: GO_AHEAD.reply })
    ).rejects.toThrow('That question changed')
    expect(rig.writes).toEqual([])
  })

  it('refuses a reply typed for one question after a second Stop in the same episode asks another', async () => {
    const rig = setup(GO_AHEAD.message)
    // a Stop with no prompt or tool hook between keeps stateStartedAt and replaces only the message
    rig.state.row = finishedCodexRow(SHORTFALL.message)
    const next = rig.source.itemFor(PANE)

    expect(next).toMatchObject({ title: SHORTFALL.title })
    expect(next?.id).not.toBe(rig.item.id)
    expect(rig.ledger.get(rig.item.id)?.resolution).not.toBeNull()
    await expect(answerThroughNeedsYou(rig, rig.item.id, GO_AHEAD.reply)).rejects.toMatchObject({
      reason: 'item_already_resolved'
    })
    expect(rig.writes).toEqual([])
  })

  it('still sends a reply through Needs you while the question is unchanged', async () => {
    const rig = setup(GO_AHEAD.message)
    rig.source.itemFor(PANE)

    await expect(answerThroughNeedsYou(rig, rig.item.id, GO_AHEAD.reply)).resolves.toMatchObject({
      item: { state: 'resolved' }
    })
    expect(rig.writes).toEqual([GO_AHEAD.reply, '\r'])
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
