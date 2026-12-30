import type {
  HostedTerminalQuickCommand,
  TerminalQuickCommandHost
} from '@/hooks/use-terminal-quick-command-hosts'
import { getHostedTerminalQuickCommandKey } from '@/hooks/use-terminal-quick-command-hosts'
import { PREVIEW_BUFFER } from '@/components/settings/terminal-preview-content'
import { getDefaultSettings } from '../../../src/shared/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import type {
  PlainSshTerminalEvent,
  PlainSshTerminalOpenResult
} from '../../../src/shared/plain-ssh-terminal'
import type { TerminalQuickCommand } from '../../../src/shared/terminal-quick-command-types'

export const terminalSettings: GlobalSettings = {
  ...getDefaultSettings('/home/storybook'),
  terminalLigatures: 'off'
}
export const terminalOutput = PREVIEW_BUFFER
export const terminalHost = { id: 'storybook-build-host', label: 'Build host' }

function hosted(command: TerminalQuickCommand): HostedTerminalQuickCommand {
  return {
    command,
    hostId: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'This computer',
    key: getHostedTerminalQuickCommandKey(LOCAL_EXECUTION_HOST_ID, command.id)
  }
}

export const repoCommands = [
  hosted({
    id: 'test',
    label: 'Run tests',
    command: 'pnpm test',
    appendEnter: true,
    scope: { type: 'repo', repoId: 'storybook-repo' }
  })
]
export const globalCommands = [
  hosted({ id: 'status', label: 'Git status', command: 'git status --short', appendEnter: false }),
  hosted({
    id: 'review',
    label: 'Review changes',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Review the current changes.'
  })
]
export const commandHosts: TerminalQuickCommandHost[] = [
  {
    hostId: LOCAL_EXECUTION_HOST_ID,
    label: 'This computer',
    commands: []
  }
]

export function installTerminalApi<K extends keyof Window['api']>(
  key: K,
  value: Partial<NonNullable<Window['api'][K]>>
): () => void {
  function replace(object: object, property: PropertyKey, replacement: unknown): () => void {
    const previous = Object.getOwnPropertyDescriptor(object, property)
    Object.defineProperty(object, property, {
      configurable: true,
      writable: true,
      value: replacement
    })
    return () => {
      if (previous) {
        Object.defineProperty(object, property, previous)
      } else {
        Reflect.deleteProperty(object, property)
      }
    }
  }

  return window.api
    ? replace(window.api, key, { ...window.api[key], ...value })
    : replace(window, 'api', { [key]: value })
}

export type PlainSshScenario = 'opening' | 'open' | 'failed' | 'ended'

export function installPlainSshPreview(scenario: PlainSshScenario): () => void {
  const sessionId = `${terminalHost.id}-preview`
  const listeners = new Set<(event: PlainSshTerminalEvent) => void>()
  const opening =
    scenario === 'opening' ? Promise.withResolvers<PlainSshTerminalOpenResult>() : null
  const restoreApi = installTerminalApi('plainSsh', {
    async open({ targetId }) {
      if (targetId !== terminalHost.id) {
        return { ok: false, reason: 'unknown-target' }
      }
      if (opening) {
        // The fixture stays at the pre-reply boundary until the story unmounts.
        return opening.promise
      }
      if (scenario === 'failed') {
        return {
          ok: false,
          reason: 'spawn-failed',
          message: 'ssh: Could not resolve hostname build.example.invalid'
        }
      }
      for (const receive of listeners) {
        receive({
          kind: 'data',
          sessionId,
          data: '\x1b[32mbuild@preview\x1b[0m:~$ git status\r\nOn branch main\r\nworking tree clean\r\nbuild@preview:~$ '
        })
        if (scenario === 'ended') {
          receive({ kind: 'exit', sessionId, exitCode: 255 })
        }
      }
      return { ok: true, sessionId, label: terminalHost.label }
    },
    onEvent(receive) {
      listeners.add(receive)
      return () => {
        listeners.delete(receive)
      }
    },
    // The fixture is a read-only recording, not a command interpreter.
    ack() {},
    resize() {},
    write() {},
    close() {}
  })
  return () => {
    opening?.resolve({ ok: false, reason: 'cancelled' })
    restoreApi()
  }
}
