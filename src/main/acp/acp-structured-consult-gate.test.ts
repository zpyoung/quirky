import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closeProviderTimelineRigs,
  SESSION
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import {
  CONSULT_PEER_QUESTION_REPLY,
  installReadOnlySessionSource
} from '../native-chat/read-only-session-gate'
import { installHostWithLimitedChat } from '../native-chat/limited-chat-session-test-support'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'
import type { AgentJournalMessageItem } from '../../shared/agent-session-journal-types'
import {
  openAcpAdapterRig,
  PROVIDER_SESSION,
  waitFor,
  type AcpAdapterRig
} from './acp-structured-adapter.test-support'
import { ANTIGRAVITY_LAUNCH_SPEC, type AcpLaunchSpec } from './acp-launch-specs'

const OPTIONS = [
  { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
]

let peerOf: AgentSessionPeerOf | undefined

function livePeer(retiredAt: number | null = null): AgentSessionPeerOf {
  return {
    leadSessionId: 'lead-1',
    peerKey: 'saved:neon',
    peer: {
      name: 'neon',
      agent: 'omp',
      model: 'gpt-5',
      effort: null,
      color: 'peer-1',
      harnessVersion: null
    },
    lastContextItemId: null,
    retiredAt
  }
}

beforeEach(() => {
  peerOf = livePeer()
  installReadOnlySessionSource((sessionId) =>
    sessionId === SESSION && peerOf ? { peerOf } : undefined
  )
})

afterEach(async () => {
  installReadOnlySessionSource(null)
  setStructuredAgentSessionHost(null)
  await closeProviderTimelineRigs()
})

const hello: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello' }]
}

async function runningTurn(fullAccess: boolean, spec?: AcpLaunchSpec): Promise<AcpAdapterRig> {
  const rig = await openAcpAdapterRig({ launch: { fullAccess }, ...(spec ? { spec } : {}) })
  await rig.acquire()
  await rig.adapter.dispatch({
    sessionId: SESSION,
    clientMessageId: 'send-1',
    body: hello,
    fence: 1
  })
  await rig.frame('session/prompt')
  return rig
}

function permission(rig: AcpAdapterRig, id: number, toolCall: Record<string, unknown>) {
  return rig.child().agent.request(id, 'session/request_permission', {
    sessionId: PROVIDER_SESSION,
    toolCall: { toolCallId: `call-${id}`, title: 'Tool', ...toolCall },
    options: OPTIONS
  })
}

const ALLOWED = { result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } }
const REFUSED = { result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } }

async function hasPromptRow(rig: AcpAdapterRig): Promise<boolean> {
  return (await rig.rig.rows()).some(
    (row) => row.body.kind === 'approval' || row.body.kind === 'question'
  )
}

describe('the consult peer gate on ACP requests', () => {
  it('refuses edits, unlisted commands and quirky at once, even in full access', async () => {
    const rig = await runningTurn(true)

    const edit = await permission(rig, 3, {
      kind: 'edit',
      locations: [{ path: '/workspace/project/src/app.ts' }]
    })
    const remove = await permission(rig, 4, { kind: 'execute', rawInput: { command: 'rm -rf x' } })
    const consult = await permission(rig, 5, {
      kind: 'execute',
      rawInput: { command: 'quirky consult fable "x"' }
    })
    const untitled = await permission(rig, 6, { kind: 'execute', title: 'ls' })

    for (const reply of [edit, remove, consult, untitled]) {
      expect(reply).toMatchObject(REFUSED)
    }
    expect(await hasPromptRow(rig)).toBe(false)
  })

  it('allows reads, searches and read-only commands without a prompt', async () => {
    const rig = await runningTurn(false)

    const read = await permission(rig, 3, { kind: 'read', locations: [{ path: '/w/a.ts' }] })
    const search = await permission(rig, 4, { kind: 'search' })
    const command = await permission(rig, 5, {
      kind: 'execute',
      rawInput: { command: 'git log --oneline -5' }
    })

    for (const reply of [read, search, command]) {
      expect(reply).toMatchObject(ALLOWED)
    }
    expect(await hasPromptRow(rig)).toBe(false)
  })

  it("judges a command in its dialect's own field", async () => {
    const rig = await runningTurn(false, ANTIGRAVITY_LAUNCH_SPEC)

    const list = await permission(rig, 3, {
      kind: 'execute',
      rawInput: { CommandLine: 'ls -la', WaitMsBeforeAsync: 5000 }
    })
    const touch = await permission(rig, 4, {
      kind: 'execute',
      rawInput: { CommandLine: 'touch x', WaitMsBeforeAsync: 5000 }
    })

    expect(list).toMatchObject(ALLOWED)
    expect(touch).toMatchObject(REFUSED)
    expect(await hasPromptRow(rig)).toBe(false)
  })

  it('reads the record at each request, and a retired peer stays gated', async () => {
    const rig = await runningTurn(true)
    const editCall = { kind: 'edit', locations: [{ path: '/workspace/project/src/app.ts' }] }

    expect(await permission(rig, 3, editCall)).toMatchObject(REFUSED)
    peerOf = livePeer(10)
    expect(await permission(rig, 4, editCall)).toMatchObject(REFUSED)
    peerOf = undefined
    expect(await permission(rig, 5, editCall)).toMatchObject(ALLOWED)
  })

  it("answers the agent's question with the consulted text, opening no card", async () => {
    const rig = await runningTurn(false)

    const reply = await rig.child().agent.request(7, '_x.ai/ask_user_question', {
      sessionId: PROVIDER_SESSION,
      toolCallId: 'call-7',
      questions: [{ question: 'Which file?', options: [{ label: 'a.ts' }] }]
    })

    expect(reply).toMatchObject({
      result: {
        outcome: 'accepted',
        annotations: { 'Which file?': { notes: CONSULT_PEER_QUESTION_REPLY } }
      }
    })
    expect(await hasPromptRow(rig)).toBe(false)
  })
})

describe("a lead's quirky consult on ACP", () => {
  beforeEach(() => {
    peerOf = undefined
  })

  it('allows a lone quirky consult without a prompt', async () => {
    const rig = await runningTurn(false)

    const reply = await permission(rig, 3, {
      kind: 'execute',
      rawInput: { command: 'quirky consult neon "is the cache key stable?"' }
    })

    expect(reply).toMatchObject(ALLOWED)
    expect(await hasPromptRow(rig)).toBe(false)
  })

  it('leaves a consult from a chat with a limit to the owner', async () => {
    installHostWithLimitedChat(SESSION)
    const rig = await runningTurn(false)
    void permission(rig, 3, {
      kind: 'execute',
      rawInput: { command: 'quirky consult neon "x"' }
    })

    await waitFor(async () => expect(await hasPromptRow(rig)).toBe(true))
  })

  it('leaves a compound command to the owner', async () => {
    const rig = await runningTurn(false)
    void permission(rig, 4, {
      kind: 'execute',
      rawInput: { command: 'quirky consult neon "x"; rm -rf build' }
    })

    await waitFor(async () => expect(await hasPromptRow(rig)).toBe(true))
  })
})
