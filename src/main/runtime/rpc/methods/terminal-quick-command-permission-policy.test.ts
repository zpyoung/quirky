import '../unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../shared/agent-launch-runtime-capability'
import { agentLaunchOverridesToSessionOptionValues } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { createGlobalSettingsFixture } from '../../../../shared/global-settings-test-fixture'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import { TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY } from '../../../../shared/terminal-quick-command-capabilities'
import type { TerminalAgentQuickCommand } from '../../../../shared/terminal-quick-command-types'
import { publishHostDescriptor } from '../../host-descriptor'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RuntimeClientSettingsController } from '../../runtime-client-settings'
import type { RpcRequest } from '../core'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'
import { runtimeStub } from './agent-launch.test-fixture'
import { AGENT_LAUNCH_METHODS } from './agent-launch'
import { CLIENT_UI_METHODS } from './client-ui'

const runtimeId = 'quick-command-policy-fixture'
const source = { runtimeId, sourceId: '11111111-1111-4111-8111-111111111111' }
const oldPhone = {
  callerScope: { kind: 'mobile' },
  pairedDeviceId: 'fixture-phone',
  clientKind: 'mobile',
  clientCapabilities: [AGENT_LAUNCH_RUNTIME_CAPABILITY]
} satisfies RpcDispatchStreamingOptions
const phone = {
  ...oldPhone,
  clientCapabilities: [
    ...oldPhone.clientCapabilities,
    TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY
  ]
}
const desktop = { caller: DESKTOP_RPC_CALLER } satisfies RpcDispatchStreamingOptions
const baseCommand: TerminalAgentQuickCommand = {
  id: 'permission-fixture',
  action: 'agent-prompt',
  agent: 'claude',
  label: 'Permission fixture',
  prompt: 'Inert fixture text',
  scope: { type: 'repo', repoId: 'fixture-repo' }
}
const fullAccess = withMode('full-access')

function withMode(permissionMode: string): TerminalAgentQuickCommand {
  return { ...baseCommand, launchOverrides: { optionValues: { permissionMode } } }
}

function createHarness() {
  let settings = createGlobalSettingsFixture({ terminalQuickCommands: [] })
  const updateSettings = vi.fn((updates: Partial<GlobalSettings>) => {
    settings = { ...settings, ...updates }
  })
  const controller = new RuntimeClientSettingsController({
    getSettings: () => settings,
    updateSettings
  })
  const runtime = {
    ...runtimeStub(),
    getRuntimeId: () => runtimeId,
    getClientTerminalQuickCommands: () => controller.getTerminalQuickCommands(),
    updateClientTerminalQuickCommands: controller.updateTerminalQuickCommands.bind(controller)
  }
  publishHostDescriptor(runtimeId, { installationId: source.sourceId })
  const dispatcher = new RpcDispatcher({
    // SAFETY: the explicit registry and in-memory runtime stub cover only the exercised RPCs.
    runtime: runtime as unknown as QuirkyRuntimeService,
    methods: [...CLIENT_UI_METHODS, ...AGENT_LAUNCH_METHODS]
  })
  const request = (
    method: string,
    params?: unknown,
    expectedRuntimeSource = source
  ): RpcRequest => ({
    id: 'fixture-request',
    authToken: 'fixture-token',
    method,
    params,
    expectedRuntimeSource
  })
  const write = (command: TerminalAgentQuickCommand, expectedRuntimeSource = source) =>
    request(
      'settings.updateTerminalQuickCommands',
      { mutation: { type: 'upsert', command } },
      expectedRuntimeSource
    )
  const read = request('settings.getTerminalQuickCommands')
  return { dispatcher, runtime, request, write, read, updateSettings }
}

function launchParams(command: TerminalAgentQuickCommand) {
  return {
    agent: command.agent,
    target: { kind: 'existing', worktree: 'id:wt-7' },
    surface: 'terminal',
    launchSource: 'quick_command',
    sessionOptions: agentLaunchOverridesToSessionOptionValues(command.launchOverrides)
  }
}

const saved = (...terminalQuickCommands: TerminalAgentQuickCommand[]) => ({
  ok: true,
  result: { terminalQuickCommands }
})
const fullAccessSaveRefusal = {
  ok: false,
  error: {
    code: 'invalid_argument',
    message: 'Paired clients cannot save a quick command with Full access.'
  }
}

// No prompt delivery or real launch backend is attached to these validation and receipt cases.
describe('paired quick-command permission admission', () => {
  afterEach(() => publishHostDescriptor(runtimeId, null))

  it('leaves the last scoped pick visible to the owner after a paired save is refused', async () => {
    const { dispatcher, write, read, updateSettings } = createHarness()
    const safe = withMode('ask')
    await expect(dispatcher.dispatch(write(safe), phone)).resolves.toMatchObject(saved(safe))
    await expect(dispatcher.dispatch(write(fullAccess), phone)).resolves.toMatchObject(
      fullAccessSaveRefusal
    )
    await expect(dispatcher.dispatch(read, desktop)).resolves.toEqual(
      expect.objectContaining(saved(safe))
    )
    expect(updateSettings).toHaveBeenCalledOnce()
  })

  it('preserves the owner desktop pick when a legacy phone omits launch options', async () => {
    const { dispatcher, write, read, updateSettings } = createHarness()
    await expect(dispatcher.dispatch(write(fullAccess), desktop)).resolves.toMatchObject(
      saved(fullAccess)
    )
    await expect(dispatcher.dispatch(read, oldPhone)).resolves.toEqual(
      expect.objectContaining(saved(baseCommand))
    )
    await expect(
      dispatcher.dispatch(write({ ...baseCommand, label: 'Legacy edit' }), oldPhone)
    ).resolves.toMatchObject(fullAccessSaveRefusal)
    await expect(dispatcher.dispatch(read, desktop)).resolves.toEqual(
      expect.objectContaining(saved(fullAccess))
    )
    expect(updateSettings).toHaveBeenCalledOnce()
  })

  it.each(['ask', 'accept-edits', 'plan'])(
    'admits scoped %s without dropping it at the terminal boundary',
    async (mode) => {
      const { dispatcher, runtime, request, write } = createHarness()
      const command = withMode(mode)
      await expect(dispatcher.dispatch(write(command), phone)).resolves.toMatchObject(
        saved(command)
      )
      await expect(
        dispatcher.dispatch(request('agent.launch', launchParams(command)), phone)
      ).resolves.toMatchObject({
        ok: true,
        result: { outcome: { kind: 'terminal', handle: 'term_1' } }
      })
      expect(runtime.createTerminal).toHaveBeenCalledExactlyOnceWith(
        'id:wt-7',
        expect.objectContaining({ launchPreferences: { optionValues: { permissionMode: mode } } })
      )
    }
  )

  it.each([
    ['current', phone],
    ['legacy options', oldPhone]
  ] as const)(
    'refuses the disallowed mode before %s paired replay can record a launch',
    async (_name, caller) => {
      const { dispatcher, runtime, request } = createHarness()
      const launch = request('agent.launchReplay', {
        ...launchParams(fullAccess),
        operationId: createStructuredAgentSessionOperationId(
          () => source.sourceId,
          1_800_000_000_000
        )
      })
      await expect(dispatcher.dispatch(launch, caller)).resolves.toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'Paired clients cannot launch an agent with Full access.'
        }
      })
      expect(runtime.openAgentSessionRecordStore).not.toHaveBeenCalled()
      expect(runtime.createTerminal).not.toHaveBeenCalled()
    }
  )

  it('does not fall back to an unfenced save or launch on a different runtime', async () => {
    const { dispatcher, runtime, request, write, read, updateSettings } = createHarness()
    const wrongHost = { ...source, runtimeId: 'different-runtime-fixture' }
    const safe = withMode('ask')
    for (const call of [
      write(safe, wrongHost),
      request('agent.launch', launchParams(safe), wrongHost)
    ]) {
      await expect(dispatcher.dispatch(call, phone)).resolves.toMatchObject({
        ok: false,
        error: { code: 'runtime_source_mismatch' }
      })
    }
    await expect(dispatcher.dispatch(read, desktop)).resolves.toMatchObject(saved())
    expect(updateSettings).not.toHaveBeenCalled()
    expect(runtime.createTerminal).not.toHaveBeenCalled()
  })
})
