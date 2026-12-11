import { describe, expect, it, vi } from 'vitest'
import { LEGACY_MAX_QUICK_COMMAND_AGENT_PROMPT_LENGTH } from '../../../../shared/terminal-quick-command-prompt-limit'
import type { TerminalQuickCommand } from '../../../../shared/terminal-quick-command-types'
import {
  TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY
} from '../../../../shared/terminal-quick-command-capabilities'
import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '../../../../shared/terminal-quick-commands'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcRequest } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { CLIENT_UI_METHODS } from './client-ui'

function makeRequest(method: string, params?: unknown): RpcRequest {
  return { id: 'req-1', authToken: 'tok', method, params }
}

describe('quick-command prompts longer than older clients accept', () => {
  const shortCommand: TerminalQuickCommand = {
    id: 'status',
    label: 'Status',
    action: 'terminal-command',
    command: 'git status',
    appendEnter: true,
    scope: { type: 'global' }
  }
  const longCommand: TerminalQuickCommand = {
    id: 'review',
    label: 'Review',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'x'.repeat(LEGACY_MAX_QUICK_COMMAND_AGENT_PROMPT_LENGTH + 1),
    scope: { type: 'global' }
  }

  function makeDispatcher(): {
    dispatcher: RpcDispatcher
    update: ReturnType<typeof vi.fn>
  } {
    const update = vi.fn(() => [shortCommand, longCommand])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers call only the quick-command methods stubbed here.
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      getClientTerminalQuickCommands: vi.fn(() => [shortCommand, longCommand]),
      updateClientTerminalQuickCommands: update
    } as unknown as QuirkyRuntimeService
    return { dispatcher: new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }), update }
  }

  it('keeps a desktop pick when an older phone changes the prompt', async () => {
    const review: TerminalQuickCommand = {
      action: 'agent-prompt',
      agent: 'codex',
      id: 'review',
      label: 'Review',
      prompt: 'Review the diff',
      scope: { type: 'global' }
    }
    const launchOverrides = {
      model: 'older-model',
      optionValues: { effort: 'high', permissionMode: 'ask' }
    }
    let commands: TerminalQuickCommand[] = [{ ...review, launchOverrides }]
    // SAFETY: this RPC pair only uses the runtime methods provided below.
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      getClientTerminalQuickCommands: () => commands,
      updateClientTerminalQuickCommands: (mutation: TerminalQuickCommandMutation) => {
        commands = applyTerminalQuickCommandMutation(commands, mutation)
        return commands
      }
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })
    const read = makeRequest('settings.getTerminalQuickCommands')
    const olderPhone = { clientKind: 'mobile' as const, clientCapabilities: [] }
    expect(await dispatcher.dispatch(read, olderPhone)).toMatchObject({
      ok: true,
      result: { terminalQuickCommands: [review] }
    })
    const edited = { ...review, prompt: 'Review only the changed tests' }
    expect(
      await dispatcher.dispatch(
        makeRequest('settings.updateTerminalQuickCommands', {
          mutation: { type: 'upsert', command: edited }
        }),
        olderPhone
      )
    ).toMatchObject({ ok: true, result: { terminalQuickCommands: [edited] } })
    const capablePhone = {
      ...olderPhone,
      clientCapabilities: [TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY]
    }
    expect(await dispatcher.dispatch(read, capablePhone)).toMatchObject({
      ok: true,
      result: { terminalQuickCommands: [{ ...edited, launchOverrides }] }
    })
  })

  it('reserves Full access quick-command saves for the host, including older-client edits', async () => {
    const command: TerminalQuickCommand = {
      action: 'agent-prompt',
      agent: 'codex',
      id: 'review',
      label: 'Review',
      prompt: 'Review the diff',
      launchOverrides: { optionValues: { permissionMode: 'full-access' } }
    }
    let commands: TerminalQuickCommand[] = []
    // SAFETY: this dispatcher only invokes the quick-command methods below.
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      getClientTerminalQuickCommands: () => commands,
      updateClientTerminalQuickCommands: (mutation: TerminalQuickCommandMutation) => {
        commands = applyTerminalQuickCommandMutation(commands, mutation)
        return commands
      }
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })
    const save = (entry: TerminalQuickCommand) =>
      makeRequest('settings.updateTerminalQuickCommands', {
        mutation: { type: 'upsert', command: entry }
      })
    const olderPhone = { clientKind: 'mobile' as const, clientCapabilities: [] }
    const capablePhone = {
      ...olderPhone,
      clientCapabilities: [TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY]
    }
    await expect(dispatcher.dispatch(save(command), capablePhone)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    expect(commands).toEqual([])
    await expect(dispatcher.dispatch(save(command))).resolves.toMatchObject({ ok: true })
    const { launchOverrides: _launchOverrides, ...legacy } = command
    await expect(
      dispatcher.dispatch(save({ ...legacy, prompt: 'Review the changed tests' }), olderPhone)
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject(command)
  })

  it('stores a long prompt instead of refusing it', async () => {
    const { dispatcher, update } = makeDispatcher()
    const response = await dispatcher.dispatch(
      makeRequest('settings.updateTerminalQuickCommands', {
        mutation: { type: 'upsert', command: longCommand }
      })
    )

    expect(response).toMatchObject({ ok: true })
    expect(update).toHaveBeenCalledWith({ type: 'upsert', command: longCommand })
  })

  it('withholds long prompts from a client that cannot read them', async () => {
    const { dispatcher } = makeDispatcher()
    const olderClient = { clientKind: 'mobile' as const, clientCapabilities: [] }

    for (const request of [
      makeRequest('settings.getTerminalQuickCommands'),
      makeRequest('settings.updateTerminalQuickCommands', {
        mutation: { type: 'delete', id: 'other' }
      })
    ]) {
      const response = await dispatcher.dispatch(request, olderClient)
      expect(response).toMatchObject({
        ok: true,
        result: { terminalQuickCommands: [shortCommand] }
      })
    }
  })

  it('publishes long prompts to clients that advertise support and to in-process callers', async () => {
    const { dispatcher } = makeDispatcher()
    for (const options of [
      {
        clientKind: 'mobile' as const,
        clientCapabilities: [TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY]
      },
      undefined
    ]) {
      const response = await dispatcher.dispatch(
        makeRequest('settings.getTerminalQuickCommands'),
        options
      )
      expect(response).toMatchObject({
        ok: true,
        result: { terminalQuickCommands: [shortCommand, longCommand] }
      })
    }
  })
})
