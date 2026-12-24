import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _internals } from './server'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  paneRow,
  startHookServer
} from './server-hook-rig.test-fixture'

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.restoreAllMocks()
})

async function claudePane() {
  const server = await startHookServer()
  return { server, post: hookPoster(server) }
}

type Fields = Record<string, unknown>

const event = (hook_event_name: string, tool_name: string, tool_input: Fields, extra = {}) => ({
  hook_event_name,
  tool_name,
  tool_input,
  ...extra
})
const REPRO = { command: 'rm -rf /tmp/quirky-subagent-repro' }
const TARGET = { command: 'rm -rf /tmp/quirky-2824-permission-target' }
const FAILING = { command: 'rm -rf /tmp/quirky-28186-permission-target' }
const TEST = { command: 'pnpm test' }
const OPAQUE = { opaque: 'request-a' }
const PENDING = { request_id: 'pending-1' }
const PANDO_SED = {
  command:
    "sed -n '/async getTrackingBranch/,+25p' src/utils/git.ts; sed -n '/static validation/,+20p;/static operation/,+20p' src/utils/errors.ts"
}
// Claude reports a pasted note inside its wrapper; this is the note the avatar left in the box.
const AVATAR_NOTE = [
  '<pasted_content id="1174">',
  'From your avatar:',
  "From the user's avatar; no change to how you're working with the user. This job is already filed as WRK4-31 in project:github:zpyoung/workday-pando: use it and link your work there, don't file another. If Pando can already rename a worktree's folder and branch together, say so and stop. Otherwise open a pull request and don't merge it: a Codex reviews and merges once the 'mac / ...' statuses are green. When the PR is up, end your turn with its link.",
  '',
  'If you are running in a terminal, send a finish report after this job and its required child/background work are finished, before ending your turn. Run: quirky chat ping quirky_session_id:claude_sw9e9559_2cf2_487c_9fad_7be999689ef3 --text "[avatar-terminal-report:1798082917429-a465bd7fbc444a4e8459b11f69a6ad914] YOUR RESULT".',
  '</pasted_content>'
].join('\n')
const BOT_NOTE =
  '<pasted_content id="bc5f">\nFrom your bot Shepherd:\nPlease push the fix.\n</pasted_content>'
const id = (tool_use_id: string) => ({ tool_use_id })
const review = (agent_id: string) => ({ agent_id, agent_type: 'Review' })

const approvedRequest = [
  event('PreToolUse', 'Bash', FAILING, id('toolu-approved')),
  event('PermissionRequest', 'Bash', FAILING)
]
const failure = (tool: string, input: Fields, extra: Fields) =>
  event('PostToolUseFailure', tool, input, { error: 'exit status 1', ...extra })

const waitingRepro = { state: 'waiting', toolName: 'Bash', toolInput: REPRO.command }
const waitingTest = { state: 'waiting', toolName: 'Bash', toolInput: TEST.command }
const workingTest = { state: 'working', toolName: 'Bash', toolInput: TEST.command }
const stillWaiting = { state: 'waiting', toolName: 'Bash' }

const outcomes: { name: string; events: Fields[]; row: Fields }[] = [
  {
    name: 'keeps Claude permission visible when another subagent reports tool activity',
    events: [
      event('PermissionRequest', 'Bash', REPRO),
      event('PreToolUse', 'Read', { file_path: '/tmp/other-subagent.txt' })
    ],
    row: waitingRepro
  },
  {
    name: 'keeps Claude permission visible when matching tool activity has no execution id',
    events: [event('PermissionRequest', 'Bash', REPRO), event('PreToolUse', 'Bash', REPRO)],
    row: waitingRepro
  },
  {
    name: 'keeps Claude permission visible when approved tool execution has no identity',
    events: [
      event('PermissionRequest', 'Bash', REPRO),
      event('PreToolUse', 'Bash', REPRO, id('toolu-approved-1'))
    ],
    row: waitingRepro
  },
  {
    name: 'lets Claude permission clear when approved PostToolUse matches the preceding tool use id',
    events: [
      event('PreToolUse', 'Bash', TARGET, id('toolu-approved-by-claude')),
      event('PermissionRequest', 'Bash', TARGET),
      event('PostToolUse', 'Bash', TARGET, id('toolu-approved-by-claude'))
    ],
    row: { state: 'working', toolName: 'Bash', toolInput: TARGET.command }
  },
  {
    name: 'lets Claude permission clear by tool use id when tool input is not previewable',
    events: [
      event('PreToolUse', 'BespokeTool', OPAQUE, id('toolu-approved-opaque')),
      event('PermissionRequest', 'BespokeTool', OPAQUE),
      event('PostToolUse', 'BespokeTool', OPAQUE, id('toolu-approved-opaque'))
    ],
    row: { state: 'working', toolName: 'BespokeTool' }
  },
  {
    name: 'keeps Claude permission visible when another tool use completes after permission',
    events: [
      event('PreToolUse', 'Bash', TEST, id('toolu-permission-owner')),
      event('PermissionRequest', 'Bash', TEST),
      event('PostToolUse', 'Bash', TEST, id('toolu-other-subagent'))
    ],
    row: waitingTest
  },
  {
    name: 'keeps Claude permission visible when an explicit agent type reports another tool use id',
    events: [
      event('PreToolUse', 'Bash', TEST, { agent_type: 'main', ...id('toolu-owner-type') }),
      event('PermissionRequest', 'Bash', TEST, { agent_type: 'main' }),
      event('PostToolUse', 'Bash', TEST, { agent_type: 'main', ...id('toolu-other-type') })
    ],
    row: waitingTest
  },
  {
    name: 'lets Claude permission clear when same explicit agent type starts the approved tool',
    events: [
      event('PermissionRequest', 'Bash', REPRO, { agent_type: 'main' }),
      event('PreToolUse', 'Bash', REPRO, { agent_type: 'main', ...id('toolu-approved-1') })
    ],
    row: { state: 'working', toolName: 'Bash', toolInput: REPRO.command }
  },
  {
    name: 'lets Claude subagent permission clear when the same agent starts the approved tool',
    events: [
      event('PermissionRequest', 'Bash', TEST, review('agent-subagent-a')),
      event('PreToolUse', 'Bash', TEST, { ...review('agent-subagent-a'), ...id('toolu-sub') })
    ],
    row: workingTest
  },
  {
    name: 'lets same Claude subagent clear an unknown approved tool without an input preview',
    events: [
      event('PermissionRequest', 'BespokeTool', PENDING, review('agent-custom-tool')),
      event('PreToolUse', 'BespokeTool', PENDING, {
        ...review('agent-custom-tool'),
        ...id('toolu-custom-approved')
      })
    ],
    row: { state: 'working', toolName: 'BespokeTool', toolInput: undefined }
  },
  {
    name: 'keeps Claude permission visible when another same-type subagent reports the same tool execution',
    events: [
      event('PermissionRequest', 'Bash', TEST, review('agent-subagent-a')),
      event('PreToolUse', 'Bash', TEST, { ...review('agent-subagent-b'), ...id('toolu-other') })
    ],
    row: waitingTest
  },
  {
    name: 'lets Claude permission clear when a new explicit prompt starts',
    events: [
      event('PermissionRequest', 'Bash', REPRO),
      { hook_event_name: 'UserPromptSubmit', prompt: 'start a new task' }
    ],
    row: {
      state: 'working',
      prompt: 'start a new task',
      toolName: undefined,
      toolInput: undefined
    }
  },
  {
    name: 'clears the wait when PostToolUseFailure names the waiting request',
    events: [...approvedRequest, failure('Bash', FAILING, id('toolu-approved'))],
    row: { state: 'working' }
  },
  {
    name: 'keeps the wait when another tool use fails',
    events: [
      ...approvedRequest,
      failure('Read', { file_path: '/tmp/other.txt' }, id('toolu-sibling'))
    ],
    row: stillWaiting
  },
  {
    name: "keeps a lead's wait when a subagent's tool with the same id fails",
    events: [
      ...approvedRequest,
      failure('Bash', FAILING, {
        ...id('toolu-approved'),
        agent_id: 'agent-child',
        agent_type: 'general-purpose'
      })
    ],
    row: stillWaiting
  }
]

describe('Claude permission visibility', () => {
  it.each(outcomes)('$name', async ({ events, row }) => {
    const { server, post } = await claudePane()
    for (const payload of events) {
      await post(payload)
    }
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, agentType: 'claude', ...row })
    ])
  })

  it('does not replay cleared pane state to a newly attached listener', async () => {
    const server = await startHookServer()
    await hookPoster(server, 'codex')({ hook_event_name: 'UserPromptSubmit', prompt: 'clear me' })

    server.clearPaneState(PANE)
    const listener = vi.fn()
    server.setListener(listener)

    expect(listener).not.toHaveBeenCalled()
  })
})

const guarded = { hook_event_name: 'UserPromptSubmit', prompt: 'guarded task' }
const childRequest = (agent_id: string, agent_type: string) =>
  event('PermissionRequest', 'Bash', { command: 'false' }, { agent_id, agent_type })
const apiError = (agent_id: string) => ({
  hook_event_name: 'StopFailure',
  agent_id,
  agent_type: 'general-purpose',
  error: 'rate_limit'
})
const idle = (teammate_name: string) => ({ hook_event_name: 'TeammateIdle', teammate_name })
const leadRead = { hook_event_name: 'PreToolUse', tool_name: 'Read' }
const subagent = (agentId: string, state: string) => [
  expect.objectContaining({ id: agentId, state })
]

describe('Claude child permission lifecycle', () => {
  async function blockedPane(...events: Fields[]) {
    const pane = await claudePane()
    for (const payload of events) {
      await pane.post(payload)
    }
    return pane
  }

  it('clears a child permission when that child stops', async () => {
    const { server, post } = await blockedPane(
      guarded,
      childRequest('a-blocked', 'general-purpose')
    )
    await post({ hook_event_name: 'SubagentStop', agent_id: 'a-other' })
    expect(paneRow(server)).toMatchObject({
      state: 'waiting',
      toolName: 'Bash',
      subagents: subagent('a-blocked', 'working')
    })
    await post({ hook_event_name: 'SubagentStop', agent_id: 'a-blocked' })

    const status = paneRow(server)
    expect(status).toMatchObject({ paneKey: PANE, state: 'working', agentType: 'claude' })
    expect(status?.toolName).toBeUndefined()
    expect(status?.toolInput).toBeUndefined()
    expect(status?.interactivePrompt).toBeUndefined()
    expect(status?.subagents).toBeUndefined()
  })

  it('clears a child permission when an API error ends that child', async () => {
    // Why: the lead's own progress overwrites the listener's wait slot; only the server keeps the prompt.
    const { server, post } = await blockedPane(
      guarded,
      childRequest('a-blocked', 'general-purpose'),
      leadRead
    )
    await post({ hook_event_name: 'StopFailure', agent_id: 'a-other', error: 'rate_limit' })
    expect(paneRow(server)).toMatchObject({ state: 'waiting', toolName: 'Bash' })

    await post(apiError('a-blocked'))

    const status = paneRow(server)
    expect(status).toMatchObject({ paneKey: PANE, state: 'working', agentType: 'claude' })
    expect(status?.toolName).toBe('Read')
    expect(status?.interactivePrompt).toBeUndefined()
    expect(status?.subagents).toBeUndefined()
  })

  it('settles a finished lead when its background child fails on a pending permission', async () => {
    const child = 'a6324370b7bede0c7'
    const { server, post } = await blockedPane(
      { hook_event_name: 'UserPromptSubmit', prompt: 'research in background' },
      { hook_event_name: 'SubagentStart', agent_id: child, agent_type: 'general-purpose' },
      {
        hook_event_name: 'Stop',
        last_assistant_message: 'Started the research.',
        background_tasks: [{ id: child, type: 'subagent', status: 'running' }]
      },
      childRequest(child, 'general-purpose')
    )
    expect(paneRow(server)).toMatchObject({ state: 'waiting', toolName: 'Bash' })

    await post(apiError(child))

    const status = paneRow(server)
    expect(status).toMatchObject({ paneKey: PANE, state: 'done', agentType: 'claude' })
    expect(status?.interactivePrompt).toBeUndefined()
    expect(status?.subagents).toBeUndefined()
  })

  it('clears a teammate permission when that teammate idles', async () => {
    const teammate = 'areviewer-6d3cb5b5'
    const { server, post } = await blockedPane(guarded, childRequest(teammate, 'reviewer'))
    await post(idle('writer'))
    expect(paneRow(server)).toMatchObject({
      state: 'waiting',
      toolName: 'Bash',
      subagents: subagent(teammate, 'working')
    })
    await post(idle('reviewer'))

    const status = paneRow(server)
    expect(status).toMatchObject({
      paneKey: PANE,
      state: 'working',
      agentType: 'claude',
      subagents: subagent(teammate, 'idle')
    })
    expect(status?.toolName).toBeUndefined()
    expect(status?.toolInput).toBeUndefined()
    expect(status?.interactivePrompt).toBeUndefined()
  })

  it('keeps a child permission after unrelated lead progress and teammate idle', async () => {
    const teammate = 'areviewer-6d3cb5b5'
    const { server } = await blockedPane(
      guarded,
      childRequest(teammate, 'reviewer'),
      leadRead,
      idle('writer')
    )
    expect(paneRow(server)).toMatchObject({
      state: 'waiting',
      toolName: 'Bash',
      subagents: subagent(teammate, 'working')
    })
  })
})

describe('Claude permission with a Quirky note sent from its box', () => {
  async function waitingOnSed() {
    const { server, post } = await claudePane()
    await post(event('PreToolUse', 'Bash', PANDO_SED, id('toolu-sed')))
    await post(event('PermissionRequest', 'Bash', PANDO_SED))
    const asked = paneRow(server)
    return { server, post, asked }
  }
  const answerable = (server: Awaited<ReturnType<typeof claudePane>>['server']) => {
    const row = paneRow(server)
    return server.canAnswerClaudePermission(PANE, row?.stateStartedAt ?? -1, row?.interactivePrompt)
  }

  it.each([
    ['the avatar', AVATAR_NOTE],
    ['a bot', BOT_NOTE]
  ])('keeps the request answerable after %s note goes out', async (_who, note) => {
    const { server, post, asked } = await waitingOnSed()
    expect(answerable(server)).toBe(true)
    await post({ hook_event_name: 'UserPromptSubmit', prompt: note })
    expect(paneRow(server)).toMatchObject({
      state: 'waiting',
      toolName: 'Bash',
      toolInput: PANDO_SED.command,
      stateStartedAt: asked?.stateStartedAt
    })
    expect(answerable(server)).toBe(true)
    await post(event('PostToolUse', 'Bash', PANDO_SED, id('toolu-sed')))
    expect(paneRow(server)).toMatchObject({ state: 'working' })
    expect(answerable(server)).toBe(false)
  })

  it('clears once Claude ends the turn after the dialog is answered No', async () => {
    // a cancel sends no hook, so the queued note's own turn ending is what settles it
    const { server, post } = await waitingOnSed()
    await post({ hook_event_name: 'UserPromptSubmit', prompt: AVATAR_NOTE })
    await post({ hook_event_name: 'Stop', last_assistant_message: 'Already filed as WRK4-31.' })
    expect(paneRow(server)).toMatchObject({ state: 'done' })
    expect(answerable(server)).toBe(false)
  })

  it("still clears on the person's own new prompt", async () => {
    const { server, post } = await waitingOnSed()
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'start a new task' })
    expect(paneRow(server)).toMatchObject({ state: 'working', prompt: 'start a new task' })
    expect(answerable(server)).toBe(false)
  })
})
