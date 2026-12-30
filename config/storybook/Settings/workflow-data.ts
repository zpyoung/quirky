import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import type { AiVaultSearchStatus } from '../../../src/shared/ai-vault-search-types'
import type { TerminalQuickCommand } from '../../../src/shared/terminal-quick-command-types'
import type { StoryEnvironment } from '../environment'
import {
  replaceProperty,
  setupSettings,
  updateSetupSettings,
  useSetupSession,
  type SetupApi
} from '../Setup/setup-data'

export const idle = async (): Promise<void> => {}
export const pending = <T>(): Promise<T> => new Promise(() => {})

let bridgeScope:
  | {
      base: Window['api'] | undefined
      fixtures: Set<object>
      restore: () => void
    }
  | undefined

function installWorkflowApi(api: SetupApi): () => void {
  const base = !bridgeScope || !bridgeScope.fixtures.has(window.api) ? window.api : bridgeScope.base
  const bridge = {
    ...base,
    ...Object.fromEntries(
      Object.entries(api).map(([key, methods]) => [
        key,
        { ...base?.[key as keyof Window['api']], ...methods }
      ])
    )
  }
  const restore = replaceProperty(window, 'api', bridge)
  if (!bridgeScope || bridgeScope.base !== base) {
    bridgeScope = { base, fixtures: new Set(), restore }
  }
  const scope = bridgeScope
  scope.fixtures.add(bridge)
  return () => {
    // Production children can use the bridge in their passive cleanups.
    queueMicrotask(() => {
      scope.fixtures.delete(bridge)
      if (window.api === bridge) {
        const previous = [...scope.fixtures].at(-1)
        if (previous) {
          replaceProperty(window, 'api', previous)
        } else {
          scope.restore()
        }
      }
      if (bridgeScope === scope && scope.fixtures.size === 0) {
        bridgeScope = undefined
      }
    })
  }
}

export function useWorkflowSettings(
  create: () => {
    environment: StoryEnvironment
    settings?: Partial<GlobalSettings>
    store?: Partial<AppState>
    api?: SetupApi
    prepare?: () => () => void
  }
): GlobalSettings | null {
  const ready = useSetupSession(() => {
    const { environment, settings, store, api, prepare } = create()
    return {
      prepare: () => {
        const restoreEnvironment = prepare?.()
        const restoreApi = api ? installWorkflowApi(api) : undefined
        return () => {
          restoreApi?.()
          restoreEnvironment?.()
        }
      },
      store: {
        settings: { ...setupSettings(environment.theme), ...settings },
        settingsSearchQuery: '',
        updateSettings: updateSetupSettings,
        updateSettingsOrThrow: updateSetupSettings,
        ...store
      }
    }
  })
  const settings = useAppStore((state) => state.settings)
  return ready ? settings : null
}

export { updateSetupSettings as updateWorkflowSettings }

export function runtimeFixture(
  handle: (method: string, params: unknown) => unknown
): SetupApi['runtime'] {
  return {
    cancelCall: () => {},
    call: async ({ method, params, callId }) => {
      const id = callId ?? 'workflow-story'
      try {
        return {
          id,
          ok: true,
          result: await handle(method, params),
          _meta: { runtimeId: 'workflow-story' }
        }
      } catch (error) {
        return { id, ok: false, error: { code: 'runtime_error', message: String(error) } }
      }
    }
  }
}

export const indexedSessions: AiVaultSearchStatus = {
  enabled: true,
  phase: 'current',
  filesIndexed: 24,
  filesDue: 0,
  filesFailed: 0,
  messagesIndexed: 187,
  degradedRoots: [],
  generation: 1,
  lastReconcileAt: 1,
  lastSweepCompletedAt: 1
}

export const lintCommand: TerminalQuickCommand = {
  id: 'lint',
  label: 'Lint changed files',
  command: 'pnpm lint:files',
  appendEnter: false
}
