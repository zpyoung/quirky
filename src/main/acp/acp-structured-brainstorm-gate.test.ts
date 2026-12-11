import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closeProviderTimelineRigs,
  SESSION
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { installBrainstormReadOnlyGateSource } from '../native-chat/brainstorm/brainstorm-read-only-gate'
import type { AgentJournalMessageItem } from '../../shared/agent-session-journal-types'
import {
  openAcpAdapterRig,
  PROVIDER_SESSION,
  waitFor,
  type AcpAdapterRig
} from './acp-structured-adapter.test-support'
import { ANTIGRAVITY_LAUNCH_SPEC, type AcpLaunchSpec } from './acp-launch-specs'

const SCRATCH = '/state/chat-scratch/0123456789abcdef0123456789abcdef'
const FOLDER = '/workspace/project/.quirky/brainstorms/csv-export'
const OPTIONS = [
  { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
]

let readOnly: boolean

beforeEach(() => {
  readOnly = true
  installBrainstormReadOnlyGateSource(async (sessionId) =>
    sessionId === SESSION && readOnly ? { scratchDir: SCRATCH, sessionFolder: FOLDER } : null
  )
})

afterEach(async () => {
  installBrainstormReadOnlyGateSource(null)
  await closeProviderTimelineRigs()
})

const hello: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello' }]
}

/** A full-access chat with a turn running, which is when the agent may ask permission. */
async function runningTurn(spec?: AcpLaunchSpec): Promise<AcpAdapterRig> {
  const rig = await openAcpAdapterRig({ launch: { fullAccess: true }, ...(spec ? { spec } : {}) })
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

describe('the read-only brainstorm gate on ACP permission requests', () => {
  it('refuses an edit outside the scratch folder even when the chat is in full access', async () => {
    const rig = await runningTurn()

    const reply = await permission(rig, 3, {
      kind: 'edit',
      locations: [{ path: '/workspace/project/src/app.ts' }]
    })

    expect(reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'reject-once' } }
    })
    expect((await rig.rig.rows()).some((row) => row.body.kind === 'approval')).toBe(false)
  })

  it('refuses deletes and moves the same way', async () => {
    const rig = await runningTurn()

    for (const [id, kind] of [
      [4, 'delete'],
      [5, 'move']
    ] as const) {
      const reply = await permission(rig, id, {
        kind,
        locations: [{ path: '/workspace/project/src/app.ts' }]
      })
      expect(reply, kind).toMatchObject({
        result: { outcome: { outcome: 'selected', optionId: 'reject-once' } }
      })
    }
  })

  it('allows an edit inside the scratch folder and a read-only `quirky brainstorm` command', async () => {
    const rig = await runningTurn()

    const edit = await permission(rig, 6, {
      kind: 'edit',
      locations: [{ path: `${SCRATCH}/step.json` }]
    })
    const command = await permission(rig, 7, {
      kind: 'execute',
      rawInput: { command: 'quirky brainstorm step --file /state/chat-scratch/x/step.json' }
    })

    for (const reply of [edit, command]) {
      expect(reply).toMatchObject({
        result: { outcome: { outcome: 'selected', optionId: 'allow-once' } }
      })
    }
  })

  it('allows a read-only command in the Antigravity command field', async () => {
    const rig = await runningTurn(ANTIGRAVITY_LAUNCH_SPEC)
    const reply = await permission(rig, 7, {
      kind: 'execute',
      rawInput: { CommandLine: 'quirky brainstorm step --file /state/chat-scratch/x/step.json' }
    })

    expect(reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } }
    })
  })

  it('leaves a command it cannot prove harmless to the owner, not to full access', async () => {
    const rig = await runningTurn()
    const reply = permission(rig, 8, { kind: 'execute', rawInput: { command: 'rm -rf build' } })

    const row = await waitFor(async () => {
      const found = (await rig.rig.rows()).find((item) => item.body.kind === 'approval')
      expect(found).toBeDefined()
      return found!
    })
    await rig.adapter.answerPrompt({
      sessionId: SESSION,
      itemId: row.itemId,
      kind: 'approval',
      response: { kind: 'option', optionId: 'reject-once' },
      fence: 1,
      commit: async () => {}
    })

    expect(await reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'reject-once' } }
    })
  })

  it('answers as full access always did when the chat has no read-only brainstorm', async () => {
    const rig = await runningTurn()
    readOnly = false

    const reply = await permission(rig, 9, {
      kind: 'edit',
      locations: [{ path: '/workspace/project/src/app.ts' }]
    })

    expect(reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } }
    })
  })
})
