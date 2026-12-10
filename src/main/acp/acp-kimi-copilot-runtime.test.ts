import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentJournalTurnBody } from '../../shared/agent-session-turn-record'
import { structuredAgentSessionCommandTurn } from '../../shared/structured-agent-session-command-turn-identity'
import {
  closeProviderTimelineRigs,
  SESSION
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { COPILOT_LAUNCH_SPEC } from '../copilot/copilot-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../kimi/kimi-acp-launch-spec'
import {
  openAcpAdapterRig,
  PROVIDER_SESSION,
  sendHello,
  waitFor,
  type AcpAdapterRig
} from './acp-structured-adapter.test-support'
import { resolveAcpLaunchInvocation } from './acp-structured-launch-resolution'
import type { SessionConfigOption } from './generated/acp-protocol.generated'

const agentMode = 'https://agentclientprotocol.com/protocol/session-modes#agent'
const planMode = 'https://agentclientprotocol.com/protocol/session-modes#plan'
const configSet = z.object({ configId: z.string(), value: z.string() })
const rigs: AcpAdapterRig[] = []

afterEach(async () => {
  await Promise.all(rigs.splice(0).map((rig) => rig.adapter.closeSession(SESSION)))
  await closeProviderTimelineRigs()
})

it('uses the pinned Kimi account instead of ambient API keys', async () => {
  const account = { variable: 'KIMI_CODE_HOME', path: '/accounts/selected' }
  const launch = await resolveAcpLaunchInvocation(KIMI_LAUNCH_SPEC, account, {
    dataDirectory: '/host-data',
    inheritedEnv: { KIMI_API_KEY: 'inherited' },
    resolveEnvironment: async () => ({
      KIMI_API_KEY: 'login-shell',
      PATH: '/tools'
    }),
    resolveLaunchEnv: () => ({ KIMI_API_KEY: 'workspace', KIMI_CODE_HOME: '/ignored' }),
    resolveCommand: () => '/tools/kimi'
  })
  expect(launch.env).toMatchObject({ KIMI_CODE_HOME: account.path, PATH: '/tools' })
  expect(launch.env).not.toHaveProperty('KIMI_API_KEY')
  expect(launch.envToDelete).toContain('KIMI_API_KEY')
})

const selector = (
  id: string,
  category: string,
  currentValue: string,
  values: string[]
): SessionConfigOption => ({
  id,
  category,
  name: id,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value }))
})
const permission = {
  sessionId: PROVIDER_SESSION,
  options: [
    { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
  ],
  toolCall: {
    toolCallId: 'call-1',
    title: 'Bash',
    content: [
      { type: 'content', content: { type: 'text', text: 'Requesting approval to run unit tests' } }
    ]
  }
}

async function providerRig(
  spec: typeof COPILOT_LAUNCH_SPEC,
  version: string,
  config: SessionConfigOption[] = [],
  options: Parameters<typeof openAcpAdapterRig>[0] = {}
) {
  let configOptions = config
  const rig = await openAcpAdapterRig({
    ...options,
    spec,
    launch: { version, ...options.launch },
    script(agent) {
      agent.on('session/new', (frame) =>
        agent.reply(frame, { sessionId: PROVIDER_SESSION, configOptions })
      )
      agent.on('session/set_config_option', (frame) => {
        const { configId, value } = configSet.parse(frame.params)
        configOptions = configOptions.map((option) =>
          option.id === configId && option.type === 'select'
            ? { ...option, currentValue: value }
            : option
        )
        agent.reply(frame, { configOptions })
      })
    }
  })
  rigs.push(rig)
  return rig
}

it('resets Kimi to Ask before a prompt and lets a person decline its command approval', async () => {
  const rig = await providerRig(KIMI_LAUNCH_SPEC, '2.5.0', [
    selector('mode', 'mode', 'auto', ['default', 'yolo', 'auto'])
  ])
  await rig.acquire()
  expect(rig.openFailure()).toBeUndefined()
  expect((await rig.frame('session/set_config_option')).params).toMatchObject({
    configId: 'mode',
    value: 'default'
  })
  await sendHello(rig, 'kimi-approval')
  const prompt = await rig.frame('session/prompt')
  const answer = rig.child().agent.request(80, 'session/request_permission', permission)
  const approval = await waitFor(async () => {
    const row = (await rig.rig.rows()).find(({ body }) => body.kind === 'approval')
    expect(row?.body).toMatchObject({ description: 'run unit tests' })
    return row!
  })
  await rig.adapter.answerPrompt({
    sessionId: SESSION,
    itemId: approval.itemId,
    kind: 'approval',
    response: { kind: 'option', optionId: 'deny' },
    fence: 1,
    commit: async () => {}
  })
  expect((await answer).result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
  rig.child().agent.reply(prompt, { stopReason: 'end_turn' })
  await rig.settle()
})

it('keeps Copilot Agent/Plan separate from approval and applies a model pick', async () => {
  const rig = await providerRig(
    COPILOT_LAUNCH_SPEC,
    '1.0.119',
    [
      selector('allow_all', 'permissions', 'on', ['off', 'auto', 'on']),
      selector('mode', 'mode', agentMode, [agentMode, planMode]),
      selector('model', 'model', 'auto', ['auto', 'sonnet', 'auto'])
    ],
    { deps: { resolveLaunchArgs: () => ['--allow-all', '--yolo', '--log-level=warning'] } }
  )
  await rig.acquire()
  expect(rig.openFailure()).toBeUndefined()
  expect(rig.child().launch.args).toEqual(['--acp', '--log-level', 'warning'])
  expect(
    (await rig.adapter.readOptions({ sessionId: SESSION, fence: 1 })).models.map(({ id }) => id)
  ).toEqual(['auto', 'sonnet'])
  await rig.adapter.setOption({ sessionId: SESSION, fence: 1, key: 'model', value: 'sonnet' })
  await rig.adapter.setOption({
    sessionId: SESSION,
    fence: 1,
    key: 'interactionMode',
    value: 'plan'
  })
  expect(
    rig.sent('session/set_config_option').map(({ params }) => configSet.parse(params))
  ).toEqual([
    { configId: 'allow_all', value: 'off' },
    { configId: 'model', value: 'sonnet' },
    { configId: 'mode', value: planMode }
  ])
  await expect(
    rig.adapter.dispatch({
      sessionId: SESSION,
      clientMessageId: 'withheld',
      fence: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/allow-all on' }] }
    })
  ).resolves.toMatchObject({ state: 'rejected' })
  expect(rig.sent('session/prompt')).toEqual([])
})

it('on older Copilot refuses Auto before opening a session and retains explicit Full access via requests', async () => {
  const auto = await providerRig(COPILOT_LAUNCH_SPEC, '1.0.118')
  await auto.acquire({ permissionMode: 'auto' })
  expect(auto.openFailure()).toHaveProperty('message', expect.stringContaining('1.0.119'))
  expect(auto.sent('session/new')).toEqual([])

  const full = await providerRig(COPILOT_LAUNCH_SPEC, '1.0.88', [], {
    launch: { fullAccess: true }
  })
  await full.acquire({ permissionMode: 'full-access' })
  await sendHello(full, 'copilot-full')
  const prompt = await full.frame('session/prompt')
  const response = await full.child().agent.request(81, 'session/request_permission', permission)
  expect(response.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
  expect(full.sent('session/set_config_option')).toEqual([])
  full.child().agent.reply(prompt, { stopReason: 'end_turn' })
  await full.settle()
})

it.each([KIMI_LAUNCH_SPEC, COPILOT_LAUNCH_SPEC])(
  'negotiates and replies to a native grouped form for $agent',
  async (spec) => {
    const kimi = spec.agent === 'kimi'
    const config = kimi
      ? selector('mode', 'mode', 'default', ['default'])
      : selector('allow_all', 'permissions', 'off', ['off'])
    const rig = await providerRig(spec, kimi ? '2.5.0' : '1.0.119', [config])
    await rig.acquire()
    expect((await rig.frame('initialize')).params).toMatchObject({
      clientCapabilities: { elicitation: { form: {} }, terminal: false }
    })
    await sendHello(rig, 'native-question')
    const prompt = await rig.frame('session/prompt')
    const request = rig.child().agent.request(82, 'elicitation/create', {
      sessionId: PROVIDER_SESSION,
      mode: 'form',
      message: 'Choose a test',
      requestedSchema: {
        type: 'object',
        required: ['choice', 'notes'],
        properties: {
          choice: { type: 'string', enum: ['unit', 'smoke'] },
          notes: { type: 'string', title: 'Notes' },
          verbose: { type: 'boolean', title: 'Verbose output' }
        }
      }
    })
    const row = await waitFor(async () => {
      const found = (await rig.rig.rows()).find(({ body }) => body.kind === 'question')
      expect(found?.body).toMatchObject({ questions: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }] })
      return found!
    })
    const choice = kimi ? { optionIds: ['o2'] } : { optionIds: [], other: 'integration' }
    await rig.adapter.answerPrompt({
      sessionId: SESSION,
      itemId: row.itemId,
      kind: 'question',
      fence: 1,
      response: {
        kind: 'answers',
        answers: [
          { questionId: 'q1', ...choice },
          { questionId: 'q2', optionIds: [], other: 'Use a clean workspace' },
          { questionId: 'q3', optionIds: ['skip'] }
        ]
      },
      commit: async () => {}
    })
    expect((await request).result).toEqual({
      action: 'accept',
      content: { choice: kimi ? 'smoke' : 'integration', notes: 'Use a clean workspace' }
    })
    rig.child().agent.reply(prompt, { stopReason: 'end_turn' })
    await rig.settle()
  }
)

it('sends native compaction instructions on the command turn', async () => {
  const rig = await providerRig(COPILOT_LAUNCH_SPEC, '1.0.88')
  await rig.acquire()
  const turn = structuredAgentSessionCommandTurn('compact-1')
  const running = agentJournalTurnBody({ turnId: turn.turnId, state: 'running', startedAt: 4_000 })
  await rig.rig.journal.appendItem(turn.identity, running, {
    fence: 1,
    turnScope: { kind: 'thread' }
  })
  const command = {
    clientMessageId: 'compact-1',
    ...turn,
    running,
    instructions: 'Keep migration decisions'
  }
  await rig.adapter.compact({ sessionId: SESSION, fence: 1, command })
  const prompt = await rig.frame('session/prompt')
  expect(prompt.params).toMatchObject({
    prompt: [{ type: 'text', text: '/compact Keep migration decisions' }]
  })
  rig.child().agent.reply(prompt, { stopReason: 'end_turn' })
  await vi.waitFor(async () =>
    expect(
      (await rig.rig.rows()).some(
        ({ body }) => body.kind === 'status' && body.presentation === 'compaction'
      )
    ).toBe(true)
  )
})
