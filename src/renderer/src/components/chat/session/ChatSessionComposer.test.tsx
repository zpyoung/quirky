// @vitest-environment happy-dom

import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../../../shared/native-chat-shared-skills'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../../../../shared/consult/consult-capability'
import type { AgentSessionSlashCommand } from '../../../../../shared/agent-session-wire'
import {
  AGENT_MENTION_RUNTIME_CAPABILITY,
  type AgentMentionTarget
} from '../../../../../shared/agent-mention-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { StructuredAgentSessionQueuedMessagesController } from '@/components/native-chat/use-structured-agent-session-queued-messages'
import type { ComposerProps } from '../composer/composer-types'
import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../../../../shared/agent-session-brainstorm/brainstorm-capability'
import type * as StructuredAgentSessionClientModule from '@/runtime/structured-agent-session-client'
import { useBrainstorm } from '../brainstorm/use-brainstorm'
import { useConsult } from '../consult/use-consult'
import type { ChatSessionComposerProps } from './ChatSessionComposer'

type MockState = {
  composer: { current: ComposerProps | null }
  hostAgent: { current: { capabilities: { planMode?: boolean } } | undefined }
  draft: { current: boolean }
  runnable: { current: string[] }
  detected: { current: string[] | null }
  switchEngine: ReturnType<typeof vi.fn>
  releaseDraft: ReturnType<typeof vi.fn>
  supportsDormantCreate: ReturnType<typeof vi.fn>
  harness: { current: object | undefined }
  hostCapabilities: { current: ReadonlySet<string> }
  mentionList: ReturnType<typeof vi.fn>
  mentionSend: ReturnType<typeof vi.fn>
  callConsult: ReturnType<typeof vi.fn<(input: unknown) => Promise<unknown>>>
  callSession: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>
  settings: { current: object | undefined }
}

const mocks = vi.hoisted((): MockState => ({
  composer: { current: null },
  hostAgent: { current: undefined },
  draft: { current: false },
  runnable: { current: [] },
  detected: { current: [] },
  switchEngine: vi.fn(),
  releaseDraft: vi.fn(),
  supportsDormantCreate: vi.fn(),
  harness: { current: undefined },
  hostCapabilities: { current: new Set() },
  mentionList: vi.fn(),
  mentionSend: vi.fn(),
  callConsult: vi.fn<(input: unknown) => Promise<unknown>>(),
  callSession: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  settings: { current: undefined }
}))

vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  structuredAgentSessionHostKey: () => 'local',
  useStructuredAgentSessionHostCapability: (_target: RuntimeClientTarget, capability: string) =>
    mocks.hostCapabilities.current.has(capability)
}))
vi.mock('@/runtime/agent-mention-client', () => ({
  listAgentMentions: mocks.mentionList,
  sendAgentMention: mocks.mentionSend,
  createAgentMentionPingId: () => 'ping_fromcomposer1'
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: object) => unknown) =>
    selector(mocks.settings.current ? { settings: mocks.settings.current } : {})
}))
vi.mock('@/lib/runnable-chat-engines', () => ({
  listRunnableChatEngines: () => mocks.runnable.current
}))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  readDetectedAgentsForWorktree: () => mocks.detected.current
}))
vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  useStructuredAgentSessionLaunchDraft: () => mocks.draft.current
}))
vi.mock('@/lib/structured-agent-session-draft-launch', () => ({
  switchStructuredDraftEngine: mocks.switchEngine,
  releaseStructuredDraftLaunch: mocks.releaseDraft
}))

vi.mock('../composer/Composer', () => ({
  Composer: (props: ComposerProps) => {
    mocks.composer.current = props
    return null
  }
}))
vi.mock('@/runtime/use-host-structured-agent', () => ({
  useHostStructuredAgent: () => mocks.hostAgent.current,
  useStructuredAgentAcceptsImages: () => true
}))
vi.mock('@/components/native-chat/NativeChatComposerNotices', () => ({
  NativeChatPromptSlotNotices: () => null
}))
vi.mock('@/components/native-chat/native-chat-composer-draft-store', () => ({
  structuredAgentSessionDraftScopeKey: (sessionId: string) => `structured:${sessionId}`
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string) => agent
}))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('../consult/consult-call', () => ({
  callConsult: (input: unknown) => mocks.callConsult(input)
}))
vi.mock('../consult/DebateSheet', () => ({ DebateSheet: () => null }))
vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => ({
  ...(await importOriginal<typeof StructuredAgentSessionClientModule>()),
  callStructuredAgentSession: (...args: unknown[]) => mocks.callSession(...args),
  supportsStructuredAgentSessionCreateMessage: mocks.supportsDormantCreate
}))
vi.mock('../composer/use-composer-harness-switch', () => ({
  useComposerHarnessSwitch: () => ({ harness: mocks.harness.current, confirm: null, failure: null })
}))

import { ChatSessionComposer } from './ChatSessionComposer'

const TARGET: RuntimeClientTarget = { kind: 'local' }

function baseController(overrides: Record<string, unknown> = {}) {
  return {
    fence: 3,
    conversationCommands: ['compact'],
    sessionCommands: undefined,
    optionSurface: {},
    setStructuredOption: vi.fn(),
    acceptsImages: true,
    canStop: false,
    send: vi.fn((): boolean | 'queued' => true),
    runConversationCommand: vi.fn(async () => ({ accepted: true, error: null })),
    ...overrides
  }
}

/** Wires the chat's real consult controller, so routing reaches the host's consult methods. */
function ConsultComposer(props: ChatSessionComposerProps): React.JSX.Element {
  const consult = useConsult({ sessionId: props.sessionId, target: props.target, fence: 3 })
  return <ChatSessionComposer {...props} consult={consult} />
}

/** Wires the chat's real brainstorm controller, so a start reaches the host's brainstorm method. */
function BrainstormComposer(
  props: ChatSessionComposerProps & { awaitingIdea?: boolean }
): React.JSX.Element {
  const { awaitingIdea = false, ...rest } = props
  const { actions } = useBrainstorm({
    sessionId: rest.sessionId,
    target: rest.target,
    agent: rest.agent,
    journalItems: [],
    fence: 3,
    agentLabel: 'Claude'
  })
  return <ChatSessionComposer {...rest} brainstorm={{ awaitingIdea, start: actions.start }} />
}

function renderComposer(
  controller: ReturnType<typeof baseController>,
  props: Partial<ChatSessionComposerProps> = {},
  Subject:
    | typeof ChatSessionComposer
    | typeof ConsultComposer
    | typeof BrainstormComposer = ChatSessionComposer
) {
  const onError = vi.fn()
  const sendThroughLaunch = vi.fn(
    (_text: string, _withImages: boolean, send: () => boolean | 'queued') => send()
  )
  render(
    <Subject
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the composer reads only the fields baseController supplies.
      controller={controller as unknown as ChatSessionComposerProps['controller']}
      sessionId="session-1"
      agent="claude"
      target={TARGET}
      tabId="tab-1"
      paneKey="tab-1:session-1"
      worktreeId="wt-1"
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the composer only forwards the queue to the stubbed Composer.
      queue={{ cards: [] } as unknown as StructuredAgentSessionQueuedMessagesController}
      sendThroughLaunch={sendThroughLaunch}
      starting={false}
      transportEnabled
      sendBlockedReason={null}
      unavailableHint={undefined}
      working={false}
      onStop={undefined}
      notices={[]}
      onError={onError}
      {...props}
    />
  )
  return { onError, sendThroughLaunch }
}

beforeEach(() => {
  mocks.composer.current = null
  mocks.hostAgent.current = undefined
  mocks.draft.current = false
  mocks.runnable.current = []
  mocks.detected.current = []
  mocks.switchEngine.mockReset()
  mocks.releaseDraft.mockReset()
  mocks.supportsDormantCreate.mockReset()
  mocks.harness.current = undefined
  mocks.hostCapabilities.current = new Set()
  mocks.mentionList.mockReset()
  mocks.mentionSend.mockReset()
  mocks.callConsult.mockReset()
  mocks.callConsult.mockResolvedValue({})
  mocks.callSession.mockReset()
  mocks.settings.current = undefined
})
afterEach(cleanup)

function mentionTarget(handle: string, sessionId: string): AgentMentionTarget {
  return {
    handle,
    kind: 'structured',
    sessionId,
    liveSessionId: sessionId,
    terminalHandle: null,
    agent: 'codex',
    name: 'Tests',
    workspaceId: 'wt-1'
  }
}

describe('ChatSessionComposer agent pings', () => {
  beforeEach(() => {
    mocks.hostCapabilities.current = new Set([AGENT_MENTION_RUNTIME_CAPABILITY])
    mocks.mentionList.mockResolvedValue({
      agents: [mentionTarget('alpha', 'session-1'), mentionTarget('neon', 'session-2')]
    })
  })

  it('sends an @@handle as a ping from this chat and gives its own agent no turn', async () => {
    mocks.mentionSend.mockResolvedValue({ delivery: 'accepted' })
    const controller = baseController()
    const { sendThroughLaunch } = renderComposer(controller)
    await waitFor(() => expect(mocks.composer.current?.mentions?.agents).toHaveLength(1))

    const result = await mocks.composer.current?.onSubmit('@@neon check the failing test', [])

    expect(mocks.mentionSend).toHaveBeenCalledExactlyOnceWith(TARGET, {
      to: 'neon',
      text: 'check the failing test',
      fromSessionId: 'session-1',
      pingId: 'ping_fromcomposer1'
    })
    expect(result).toBe(true)
    expect(controller.send).not.toHaveBeenCalled()
    expect(sendThroughLaunch).not.toHaveBeenCalled()
  })

  it('waits for the exact draft chat to exist at rest before sending its first ping', async () => {
    mocks.draft.current = true
    mocks.runnable.current = ['claude']
    mocks.supportsDormantCreate.mockResolvedValue(true)
    mocks.mentionSend.mockResolvedValue({ delivery: 'accepted' })
    const ready = Promise.withResolvers<{ sessionId: string; fence: number }>()
    mocks.releaseDraft.mockReturnValue(ready.promise)
    const controller = baseController()
    const { sendThroughLaunch } = renderComposer(controller, {
      starting: true,
      transportEnabled: false
    })

    const result = mocks.composer.current?.onSubmit('@@neon check the failing test', [])
    await waitFor(() =>
      expect(mocks.releaseDraft).toHaveBeenCalledExactlyOnceWith('wt-1', 'session-1', {
        requireAtRest: true
      })
    )
    expect(mocks.mentionSend).not.toHaveBeenCalled()
    ready.resolve({ sessionId: 'session-1', fence: 0 })

    await expect(result).resolves.toBe(true)
    expect(mocks.mentionSend).toHaveBeenCalledExactlyOnceWith(TARGET, {
      to: 'neon',
      text: 'check the failing test',
      fromSessionId: 'session-1',
      pingId: 'ping_fromcomposer1'
    })
    expect(sendThroughLaunch).not.toHaveBeenCalled()
    expect(controller.send).not.toHaveBeenCalled()
  })

  it('does not create or send a draft ping on a host that would start the origin agent', async () => {
    mocks.draft.current = true
    mocks.runnable.current = ['claude']
    mocks.supportsDormantCreate.mockResolvedValue(false)
    const controller = baseController()
    const { onError, sendThroughLaunch } = renderComposer(controller, { transportEnabled: false })

    expect(await mocks.composer.current?.onSubmit('@@neon check the failing test', [])).toBe(false)
    expect(onError).toHaveBeenLastCalledWith(
      expect.stringContaining("can't open a chat from a ping")
    )
    expect(mocks.releaseDraft).not.toHaveBeenCalled()
    expect(mocks.mentionSend).not.toHaveBeenCalled()
    expect(sendThroughLaunch).not.toHaveBeenCalled()
    expect(controller.send).not.toHaveBeenCalled()
  })

  it('leaves its own handle out of the @@ list', async () => {
    renderComposer(baseController())

    await waitFor(() =>
      expect(mocks.composer.current?.mentions?.agents.map((agent) => agent.handle)).toEqual([
        'neon'
      ])
    )
  })

  it('keeps the draft and shows the refusal when the host refuses the ping', async () => {
    const { RuntimeRpcCallError } = await import('@/runtime/runtime-rpc-result')
    mocks.mentionSend.mockRejectedValue(
      new RuntimeRpcCallError({
        id: '1',
        ok: false,
        error: { code: 'mention_target_unreachable', message: 'closed' }
      })
    )
    const controller = baseController()
    const { onError } = renderComposer(controller)

    const result = await mocks.composer.current?.onSubmit('@@neon hello', [])

    expect(result).toBe(false)
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining("can't be reached"))
    expect(controller.send).not.toHaveBeenCalled()
  })

  it('sends a single-@ draft to this chat as text: @ names files only', async () => {
    const controller = baseController()
    renderComposer(controller)

    await mocks.composer.current?.onSubmit('@neon check this', [])

    expect(mocks.mentionSend).not.toHaveBeenCalled()
    expect(controller.send).toHaveBeenCalledWith('@neon check this', [])
  })
})

describe('ChatSessionComposer @@ routing between pings and consults', () => {
  beforeEach(() => {
    mocks.hostCapabilities.current = new Set([
      AGENT_MENTION_RUNTIME_CAPABILITY,
      AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY
    ])
    mocks.mentionList.mockResolvedValue({
      agents: [mentionTarget('alpha', 'session-1'), mentionTarget('neon', 'session-2')]
    })
    mocks.mentionSend.mockResolvedValue({ delivery: 'accepted' })
  })

  it('pings live-chat handles and consults peers, never both', async () => {
    const controller = baseController()
    const { onError } = renderComposer(controller, {}, ConsultComposer)

    expect(await mocks.composer.current?.onSubmit('@@neon run the tests', [])).toBe(true)
    expect(mocks.mentionSend).toHaveBeenCalledOnce()
    expect(mocks.callConsult).not.toHaveBeenCalled()

    expect(await mocks.composer.current?.onSubmit('@@fable is this safe?', [])).toBe(true)
    expect(mocks.callConsult).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'agentSession.consult.ownerSend' })
    )

    expect(await mocks.composer.current?.onSubmit('@@neon @@fable compare notes', [])).toBe(false)
    expect(onError).toHaveBeenLastCalledWith('Send pings and consults as separate messages.')
    expect(mocks.mentionSend).toHaveBeenCalledOnce()
    expect(mocks.callConsult).toHaveBeenCalledOnce()
    expect(controller.send).not.toHaveBeenCalled()
  })

  it('consults a saved peer whose name a live chat also holds', async () => {
    mocks.settings.current = {
      consultPeers: [
        {
          id: 'p1',
          name: 'neon',
          agent: 'claude',
          model: 'claude-fable-5-2',
          effort: null,
          color: null
        }
      ]
    }
    renderComposer(baseController(), {}, ConsultComposer)

    expect(await mocks.composer.current?.onSubmit('@@neon is this safe?', [])).toBe(true)

    expect(mocks.mentionSend).not.toHaveBeenCalled()
    expect(mocks.callConsult).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'agentSession.consult.ownerSend' })
    )
  })
})

describe('ChatSessionComposer', () => {
  it('prompts the avatar’s chat as the avatar, and any other chat as its agent', () => {
    renderComposer(baseController(), { avatar: { takeMessagePrefix: () => null } })
    expect(mocks.composer.current?.idlePlaceholder).toBe('Message the avatar…')
    cleanup()
    renderComposer(baseController())
    expect(mocks.composer.current?.idlePlaceholder).toBeUndefined()
  })

  it('moves queued messages under the runtime fence the queue was read at', () => {
    renderComposer(baseController({ fence: 7 }))

    expect(mocks.composer.current?.queueMove).toEqual({
      target: TARGET,
      sessionId: 'session-1',
      fence: 7
    })
  })

  it('keeps a missing fence as null so the queue never moves under a guessed one', () => {
    renderComposer(baseController({ fence: null }))

    expect(mocks.composer.current?.queueMove?.fence).toBeNull()
  })

  it.each([
    [{ capabilities: { planMode: true } }, true],
    [{ capabilities: {} }, false],
    [undefined, false]
  ])('offers plan mode from the agent capabilities: %j', (hostAgent, expected) => {
    mocks.hostAgent.current = hostAgent
    renderComposer(baseController())

    expect(mocks.composer.current?.planModeAvailable).toBe(expected)
  })

  it('sends through the launch gate with the attachments and returns its verdict', async () => {
    const controller = baseController({ send: vi.fn(() => 'queued') })
    const { sendThroughLaunch } = renderComposer(controller)
    const attachments = [{ path: '/tmp/a.png', previewUri: '/tmp/a.png' }]

    const result = await mocks.composer.current?.onSubmit('look', attachments)

    expect(sendThroughLaunch.mock.calls[0]?.slice(0, 2)).toEqual(['look', true])
    expect(controller.send).toHaveBeenCalledWith('look', attachments)
    expect(result).toBe('queued')
  })

  it('steers the typed message without sending a different queued card', async () => {
    const controller = baseController()
    renderComposer(controller, { working: true })

    await mocks.composer.current?.onSubmit('actually, use bun', [], { intent: 'steer' })

    expect(controller.send).toHaveBeenCalledWith('actually, use bun', [], { steer: true })
  })

  it('treats a steer on an idle chat as an ordinary send', async () => {
    const controller = baseController({ send: vi.fn(() => true) })
    renderComposer(controller)

    await mocks.composer.current?.onSubmit('hello', [], { intent: 'steer' })

    expect(controller.send).toHaveBeenCalledWith('hello', [])
  })

  it('does not steer a plain send that queued', async () => {
    const controller = baseController({ send: vi.fn(() => 'queued') })
    renderComposer(controller)

    await mocks.composer.current?.onSubmit('later', [], { intent: 'send' })
    await mocks.composer.current?.onSubmit('later', [])

    expect(controller.send).toHaveBeenNthCalledWith(1, 'later', [])
    expect(controller.send).toHaveBeenNthCalledWith(2, 'later', [])
  })

  it('refuses a send while the host may take no turn, keeping the draft', async () => {
    const controller = baseController()
    const { onError, sendThroughLaunch } = renderComposer(controller, {
      sendBlockedReason: 'Checking whether Claude is ready…'
    })

    const result = await mocks.composer.current?.onSubmit('hello', [])

    expect(result).toBe(false)
    expect(onError).toHaveBeenCalledWith('Checking whether Claude is ready…')
    expect(sendThroughLaunch).not.toHaveBeenCalled()
    expect(controller.send).not.toHaveBeenCalled()
  })

  it('runs a host command through the session and reports its refusal', async () => {
    const controller = baseController({
      runConversationCommand: vi.fn(async () => ({
        accepted: false,
        error: 'Wait for the agent to finish.',
        refusedWhile: 'working'
      }))
    })
    const { onError } = renderComposer(controller)

    mocks.composer.current?.onRunCommand?.({ name: 'compact', kind: 'host' })
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith('Wait for the agent to finish.', {
        refusedWhile: 'working'
      })
    )
    expect(controller.runConversationCommand).toHaveBeenCalledWith('compact')
  })

  it('disables the composer while the chat waits on an install', () => {
    renderComposer(baseController(), { unavailableHint: 'Install Claude' })

    expect(mocks.composer.current?.disabled).toBe(true)
  })
})

describe('ChatSessionComposer shared skills', () => {
  const pdf: AgentSessionSlashCommand = {
    name: 'pdf',
    kind: 'skill',
    path: '/skills/pdf/SKILL.md',
    source: { kind: 'personal', label: 'Personal' }
  }
  const pendingSkill: AgentSessionSlashCommand = { ...pdf, name: 'deploy', pending: 'added' }

  it('lists the catalog rows with their tags when the host merges the catalog', () => {
    mocks.hostCapabilities.current = new Set([AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY])
    renderComposer(baseController({ sessionCommands: [pdf] }))

    expect(
      mocks.composer.current?.commands?.find((command) => command.name === 'pdf')
    ).toMatchObject({
      path: pdf.path,
      source: pdf.source
    })
  })

  it('keeps today’s plain rows against a host that does not', () => {
    renderComposer(baseController({ sessionCommands: [pdf] }))

    expect(mocks.composer.current?.commands?.find((command) => command.name === 'pdf')).toEqual({
      name: 'pdf',
      kind: 'skill'
    })
  })

  it('sends the picked skill as a ref beside its slash text', async () => {
    mocks.hostCapabilities.current = new Set([AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY])
    const controller = baseController({ sessionCommands: [pdf] })
    renderComposer(controller)

    await mocks.composer.current?.onSubmit('/pdf merge these', [])

    expect(controller.send).toHaveBeenCalledWith('/pdf merge these', [], {
      skills: [{ name: 'pdf', path: '/skills/pdf/SKILL.md' }]
    })
  })

  it('sends no refs for a draft naming no listed skill, or one that arrives at the next start', async () => {
    mocks.hostCapabilities.current = new Set([AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY])
    const controller = baseController({ sessionCommands: [pdf, pendingSkill] })
    renderComposer(controller)

    await mocks.composer.current?.onSubmit('merge these', [])
    await mocks.composer.current?.onSubmit('/deploy now', [])

    expect(controller.send).toHaveBeenNthCalledWith(1, 'merge these', [])
    expect(controller.send).toHaveBeenNthCalledWith(2, '/deploy now', [])
  })

  it('sends the text alone against a host that does not merge the catalog', async () => {
    const controller = baseController({ sessionCommands: [pdf] })
    renderComposer(controller)

    await mocks.composer.current?.onSubmit('/pdf merge these', [])

    expect(controller.send).toHaveBeenCalledWith('/pdf merge these', [])
  })
})

describe('ChatSessionComposer engine choice', () => {
  it('shows a sent chat its engine, read-only', () => {
    renderComposer(baseController())

    expect(mocks.composer.current?.engineChoice).toMatchObject({
      engines: [{ id: 'claude', label: 'claude' }],
      current: 'claude',
      locked: true
    })
    expect(mocks.composer.current?.disabled).toBe(false)
  })

  it('hands a sent chat the engine switch, and a draft only its own engine pick', () => {
    mocks.harness.current = { heading: 'Engine' }
    renderComposer(baseController())
    expect(mocks.composer.current?.harness).toBe(mocks.harness.current)

    mocks.draft.current = true
    mocks.runnable.current = ['claude', 'codex']
    renderComposer(baseController())
    expect(mocks.composer.current?.harness).toBeUndefined()
    expect(mocks.composer.current?.engineChoice?.locked).toBe(false)
  })

  it('offers a draft the engines its host can run, and switches to the one picked', () => {
    mocks.draft.current = true
    mocks.runnable.current = ['claude', 'codex']
    renderComposer(baseController())

    const choice = mocks.composer.current?.engineChoice
    expect(choice).toMatchObject({
      engines: [
        { id: 'claude', label: 'claude' },
        { id: 'codex', label: 'codex' }
      ],
      current: 'claude',
      locked: false
    })
    choice?.onPick('codex')
    expect(mocks.switchEngine).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      sessionId: 'session-1',
      engine: 'codex'
    })
  })

  it('moves a draft off an engine the host cannot run, and cannot send meanwhile', async () => {
    mocks.draft.current = true
    mocks.runnable.current = ['codex']
    const { sendThroughLaunch } = renderComposer(baseController())

    expect(mocks.composer.current?.engineChoice?.current).toBeNull()
    expect(mocks.composer.current?.disabled).toBe(true)
    expect(await mocks.composer.current?.onSubmit('hello', [])).toBe(false)
    expect(sendThroughLaunch).not.toHaveBeenCalled()
    expect(mocks.switchEngine).toHaveBeenCalledOnce()
    expect(mocks.switchEngine).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      sessionId: 'session-1',
      engine: 'codex'
    })
  })

  it('switches nothing for a draft whose engine the host still runs', () => {
    mocks.draft.current = true
    mocks.runnable.current = ['claude', 'codex']
    renderComposer(baseController())

    expect(mocks.switchEngine).not.toHaveBeenCalled()
  })

  it('disables the composer and says why when no engine is installed here', async () => {
    mocks.draft.current = true
    mocks.runnable.current = []
    const { onError, sendThroughLaunch } = renderComposer(baseController())

    expect(mocks.composer.current?.disabled).toBe(true)
    expect(await mocks.composer.current?.onSubmit('hello', [])).toBe(false)
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining('No chat engine is installed here')
    )
    expect(sendThroughLaunch).not.toHaveBeenCalled()
  })

  it('waits for the host inventory rather than calling an unlisted host engine-less', () => {
    mocks.draft.current = true
    mocks.detected.current = null
    mocks.runnable.current = []
    renderComposer(baseController())

    expect(mocks.composer.current?.disabled).toBe(false)
    expect(mocks.composer.current?.engineChoice).toMatchObject({
      engines: [{ id: 'claude', label: 'claude' }],
      current: 'claude'
    })
  })

  describe('the avatar composer (SC-10)', () => {
    const avatar = (prefix: string | null) => ({ takeMessagePrefix: vi.fn(() => prefix) })

    it('never steers: a steer while a turn runs queues the message and leaves the turn alone', async () => {
      const controller = baseController({ send: vi.fn(() => 'queued') })
      renderComposer(controller, { avatar: avatar(null), working: true })

      const result = await mocks.composer.current?.onSubmit('also pause billing', [], {
        intent: 'steer'
      })

      expect(result).toBe('queued')
      expect(controller.send).toHaveBeenCalledWith('also pause billing', [])
    })

    it('Stop interrupts the running turn through the chat stop', () => {
      const onStop = vi.fn()
      renderComposer(baseController({ canStop: true }), {
        avatar: avatar(null),
        working: true,
        onStop
      })

      expect(mocks.composer.current).toMatchObject({ working: true, canStop: true })
      mocks.composer.current?.onStop?.()
      expect(onStop).toHaveBeenCalledTimes(1)
    })

    it('sends the screen-context envelope ahead of the message, taken once per send', async () => {
      const controller = baseController()
      const screen = avatar('<screen-context>{}</screen-context>')
      const { sendThroughLaunch } = renderComposer(controller, { avatar: screen })

      await mocks.composer.current?.onSubmit('start the rounding fix', [])

      const outgoing = '<screen-context>{}</screen-context>\nstart the rounding fix'
      expect(screen.takeMessagePrefix).toHaveBeenCalledTimes(1)
      expect(sendThroughLaunch.mock.calls[0]?.slice(0, 2)).toEqual([outgoing, false])
      expect(controller.send).toHaveBeenCalledWith(outgoing, [])
    })

    it('offers no engine switch', () => {
      mocks.harness.current = { kind: 'switch' }
      renderComposer(baseController(), { avatar: avatar(null) })

      expect(mocks.composer.current?.harness).toBeUndefined()
    })

    // the model and mode chips, their slash commands and Shift+Tab all hang off `settings`
    it('shows no model or permission picker, while any other chat keeps both', () => {
      renderComposer(baseController(), { avatar: avatar(null) })
      expect(mocks.composer.current?.settings).toBeUndefined()

      renderComposer(baseController())
      expect(mocks.composer.current?.settings).toBeDefined()
    })
  })
})

describe('ChatSessionComposer consult routing', () => {
  it('sends an @@ draft to the owner consult, /debate to a debate, and a plain draft to the lead', async () => {
    mocks.hostCapabilities.current = new Set([AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY])
    const controller = baseController()
    const { sendThroughLaunch } = renderComposer(controller, {}, ConsultComposer)

    expect(await mocks.composer.current?.onSubmit('@@neon is this cache safe?', [])).toBe(true)
    expect(await mocks.composer.current?.onSubmit('/debate @@neon 2 cache invalidation', [])).toBe(
      true
    )
    expect(mocks.callConsult).toHaveBeenNthCalledWith(1, {
      target: TARGET,
      sessionId: 'session-1',
      fence: 3,
      method: 'agentSession.consult.ownerSend',
      fields: { leadSessionId: 'session-1', text: '@@neon is this cache safe?' }
    })
    expect(mocks.callConsult).toHaveBeenNthCalledWith(2, {
      target: TARGET,
      sessionId: 'session-1',
      fence: 3,
      method: 'agentSession.consult.debate.start',
      fields: {
        leadSessionId: 'session-1',
        peer: { kind: 'name', name: 'neon' },
        rounds: 2,
        topic: 'cache invalidation'
      }
    })
    expect(controller.send).not.toHaveBeenCalled()

    await mocks.composer.current?.onSubmit('hello', [])

    expect(sendThroughLaunch).toHaveBeenCalledTimes(1)
    expect(controller.send).toHaveBeenCalledWith('hello', [])
    expect(mocks.callConsult).toHaveBeenCalledTimes(2)
  })

  it('sends every draft to the lead as text when the host does not serve consults', async () => {
    const controller = baseController()
    renderComposer(controller, {}, ConsultComposer)

    await mocks.composer.current?.onSubmit('@@neon is this cache safe?', [])
    await mocks.composer.current?.onSubmit('/debate @@neon 2 cache invalidation', [])

    expect(mocks.callConsult).not.toHaveBeenCalled()
    expect(controller.send).toHaveBeenNthCalledWith(1, '@@neon is this cache safe?', [])
    expect(controller.send).toHaveBeenNthCalledWith(2, '/debate @@neon 2 cache invalidation', [])
  })
})

describe('ChatSessionComposer /brainstorm', () => {
  beforeEach(() => {
    mocks.hostCapabilities.current = new Set([AGENT_SESSION_BRAINSTORM_CAPABILITY])
    mocks.callSession.mockResolvedValue({ brainstormId: 'b-1' })
  })

  it('starts a brainstorm from the idea after /brainstorm and sends no message', async () => {
    const controller = baseController()
    const { onError, sendThroughLaunch } = renderComposer(controller, {}, BrainstormComposer)

    const result = await mocks.composer.current?.onSubmit('/brainstorm a tiny todo app', [])

    expect(result).toBe(true)
    expect(mocks.callSession).toHaveBeenCalledWith(
      TARGET,
      'agentSession.brainstorm.start',
      expect.objectContaining({ idea: 'a tiny todo app' })
    )
    expect(onError).not.toHaveBeenCalledWith(expect.any(String))
    expect(controller.send).not.toHaveBeenCalled()
    expect(sendThroughLaunch).not.toHaveBeenCalled()
  })

  // a new chat counts as starting until its first send; the brainstorm hook creates it instead
  it('hands the idea to the brainstorm while the chat is still starting', async () => {
    const start = vi.fn(async () => true)
    renderComposer(baseController(), {
      starting: true,
      brainstorm: { awaitingIdea: false, start }
    })

    expect(await mocks.composer.current?.onSubmit('/brainstorm a tiny todo app', [])).toBe(true)
    expect(start).toHaveBeenCalledWith('a tiny todo app')
  })

  it('takes the whole message as the idea in a New brainstorm chat', async () => {
    const controller = baseController()
    renderComposer(controller, {}, (props: ChatSessionComposerProps) => (
      <BrainstormComposer {...props} awaitingIdea />
    ))

    expect(await mocks.composer.current?.onSubmit('a tiny todo app', [])).toBe(true)
    expect(mocks.callSession).toHaveBeenCalledWith(
      TARGET,
      'agentSession.brainstorm.start',
      expect.objectContaining({ idea: 'a tiny todo app' })
    )
    expect(controller.send).not.toHaveBeenCalled()
  })

  it('sends /brainstorm as a message when the host serves no brainstorms', async () => {
    mocks.hostCapabilities.current = new Set()
    const start = vi.fn(async () => true)
    const controller = baseController()
    renderComposer(controller, { brainstorm: { awaitingIdea: false, start } })

    await mocks.composer.current?.onSubmit('/brainstorm a tiny todo app', [])

    expect(start).not.toHaveBeenCalled()
    expect(controller.send).toHaveBeenCalledWith('/brainstorm a tiny todo app', [])
  })
})
