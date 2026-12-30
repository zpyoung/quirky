import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import type { SkillDiscoveryResult } from '../../../src/shared/skills'
import { useAppStore, type AppState } from '@/store'
import { invalidateInstalledAgentSkillDiscovery } from '@/hooks/installed-agent-skill-discovery'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/components/settings/settings-host-scope'

export const unavailableHost: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'retired-fixture-host' },
  available: false
}
export const localHost = LOCAL_SETTINGS_HOST_SCOPE
export const fixtureTime = 1_790_000_000_000

type Store = AppState
type RpcHandler = (params: unknown) => unknown
let pendingFixtureCleanup: Promise<void> | undefined

export function useAiFixture(install: () => () => void): boolean {
  const [ready, setReady] = useState(false)
  const finishUnmount = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    let cancelled = false
    let cleanup: (() => void) | undefined
    const mount = () => {
      if (!cancelled) {
        cleanup = install()
        setReady(true)
      }
    }
    if (pendingFixtureCleanup) {
      void pendingFixtureCleanup.then(mount)
    } else {
      mount()
    }
    return () => {
      cancelled = true
      if (cleanup) {
        const restore = cleanup
        const { promise, resolve } = Promise.withResolvers<void>()
        pendingFixtureCleanup = promise
        finishUnmount.current = () => {
          restore()
          pendingFixtureCleanup = undefined
          resolve()
        }
      }
    }
    // Each scenario is mounted with a fresh key; its fixture lives for that mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(
    () => () => {
      const restore = finishUnmount.current
      finishUnmount.current = undefined
      // Child passive cleanups still use the bridge (for example, to cancel RPCs).
      if (restore) {
        queueMicrotask(restore)
      }
    },
    []
  )
  return ready
}

function replaceProperty(target: object, key: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  return () => {
    if (previous) {
      Object.defineProperty(target, key, previous)
    } else {
      Reflect.deleteProperty(target, key)
    }
  }
}

export function installAiFixture(
  store: Partial<Store> = {},
  handlers: Record<string, RpcHandler> = {},
  bridges: Partial<{ [K in keyof Window['api']]: Partial<Window['api'][K]> }> = {}
): () => void {
  const original = useAppStore.getState()
  const restoreStore: Partial<Store> = {}
  for (const key of Object.keys(store)) {
    Object.defineProperty(restoreStore, key, {
      enumerable: true,
      writable: true,
      value: Reflect.get(original, key)
    })
  }
  const cleanups: (() => void)[] = []
  if (!window.api) {
    cleanups.push(replaceProperty(window, 'api', {}))
  }
  const runtime = {
    ...bridges.runtime,
    call: async ({ method, params }: Parameters<Window['api']['runtime']['call']>[0]) => {
      const handler = handlers[method]
      if (!Object.hasOwn(handlers, method) || !handler) {
        return {
          id: method,
          ok: false,
          error: { code: 'method_not_found', message: `No story fixture for ${method}` }
        }
      }
      return {
        id: method,
        ok: true,
        result: await handler(params),
        _meta: { runtimeId: 'storybook' }
      }
    },
    cancelCall: () => {}
  } satisfies Partial<Window['api']['runtime']>
  for (const [namespace, methods] of Object.entries({ ...bridges, runtime })) {
    const existing = Reflect.get(window.api, namespace)
    cleanups.push(replaceProperty(window.api, namespace, { ...existing, ...methods }))
  }
  const discoversSkills = Object.hasOwn(handlers, 'skills.discover')
  if (discoversSkills) {
    invalidateInstalledAgentSkillDiscovery()
    restoreStore.runtimeEnvironmentCatalogSettled = original.runtimeEnvironmentCatalogSettled
    restoreStore.runtimeEnvironments = original.runtimeEnvironments
    restoreStore.settings = original.settings
    useAppStore.setState({
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironments: [],
      settings: original.settings && { ...original.settings, activeRuntimeEnvironmentId: null },
      ...store
    })
  } else {
    useAppStore.setState(store)
  }
  return () => {
    if (discoversSkills) {
      invalidateInstalledAgentSkillDiscovery()
    }
    useAppStore.setState(restoreStore)
    cleanups.toReversed().forEach((cleanup) => cleanup())
  }
}

export function useAiSettings(initial: Partial<GlobalSettings> = {}) {
  const [settings, setSettings] = useState(() => ({
    ...getDefaultSettings('/storybook'),
    ...initial
  }))
  const updateSettings = useCallback(async (patch: Partial<GlobalSettings>) => {
    useAppStore.setState((state) => ({
      settings: state.settings ? { ...state.settings, ...patch } : null
    }))
    setSettings((current) => ({ ...current, ...patch }))
  }, [])
  return { settings, updateSettings }
}

export function skillResult(name?: string): SkillDiscoveryResult {
  const rootPath = '/storybook/.claude/skills'
  return {
    scannedAt: fixtureTime,
    sources: [
      {
        id: 'claude-home',
        label: 'Claude Code',
        path: rootPath,
        sourceKind: 'home',
        providers: ['claude'],
        owner: 'claude',
        exists: true
      }
    ],
    skills: name
      ? [
          {
            id: name,
            name,
            description: null,
            providers: ['claude'],
            sourceKind: 'home',
            sourceLabel: 'Claude Code',
            rootPath,
            directoryPath: `${rootPath}/${name}`,
            skillFilePath: `${rootPath}/${name}/SKILL.md`,
            installed: true,
            updatedAt: fixtureTime
          }
        ]
      : []
  }
}

export const skillBridges = {
  cli: {
    getInstallStatus: async () => ({
      platform: 'darwin',
      commandName: 'quirky',
      commandPath: '/storybook/bin/quirky',
      pathDirectory: '/storybook/bin',
      pathConfigured: true,
      launcherPath: '/storybook/bin/quirky',
      installMethod: 'symlink',
      supported: true,
      state: 'installed',
      currentTarget: '/storybook/bin/quirky',
      unsupportedReason: null,
      detail: null
    })
  }
} satisfies Parameters<typeof installAiFixture>[2]

export function unresolved<T>(): Promise<T> {
  return new Promise(() => {})
}
