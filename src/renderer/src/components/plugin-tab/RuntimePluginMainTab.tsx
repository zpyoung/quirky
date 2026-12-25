import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentsRetired
} from '@/runtime/runtime-environment-revision'
import { PLUGIN_RUNTIME_PANELS_CAPABILITY } from '../../../../shared/host-runtime-capabilities'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import {
  isPluginPanelTabKey,
  RUNTIME_PLUGIN_TAB_PREFIX
} from '../../../../shared/plugins/plugin-tab-key'
import type { PluginPanelActionOutcome } from '../../../../shared/plugins/plugin-panel-bridge'
import type { PluginPanelPush } from '../../../../shared/plugins/plugin-panel-push'
import {
  containRuntimePluginPanelHtml,
  readRuntimeMainPluginPanels,
  runtimePluginPanelEntrySchema,
  runtimePluginPanelFrameSchema,
  type RuntimePluginPanel
} from '../../../../shared/plugins/runtime-plugin-panels'
import { PluginPanelSurface, type PluginPanelClient } from '../right-sidebar/PluginPanel'

type RemoteTarget = { kind: 'environment'; environmentId: string }

function createPluginPanelConnection(environmentId: string) {
  const target: RemoteTarget = { kind: 'environment', environmentId }
  const pairing = getRuntimeEnvironmentRevision(environmentId)
  const changed = new Set<Parameters<PluginPanelClient['onChanged']>[0]>()
  const pushes = new Set<Parameters<PluginPanelClient['onPanelPush']>[0]>()
  const options = { expectedEnvironmentPairingRevision: pairing }
  let retired = false
  let opensLinks = false
  const panelAction: PluginPanelClient['panelAction'] = async (call) => {
    if (retired) {
      return { ok: false, code: 'unavailable', error: 'The panel host changed.' }
    }
    return (
      await callRuntimeRpc<{ outcome: PluginPanelActionOutcome }>(
        target,
        'plugins.panelAction',
        call,
        options
      )
    ).outcome
  }
  const client: PluginPanelClient = {
    executionHostId: `runtime:${environmentId}`,
    async readPanelEntry(params) {
      if (retired) {
        return null
      }
      const entry = runtimePluginPanelEntrySchema
        .nullable()
        .parse(await callRuntimeRpc(target, 'plugins.readPanelEntry', params, options))
      opensLinks = entry?.opensLinks === true
      return entry && !retired
        ? { ...entry, html: containRuntimePluginPanelHtml(entry.html) }
        : null
    },
    panelAction,
    openLink: async (sessionToken, href) => {
      if (opensLinks && !retired && /^https?:/i.test(href)) {
        await window.api.shell.openUrl(href)
        return { ok: true, value: { opened: true } }
      }
      return panelAction({ sessionToken, action: 'shell.openExternal', params: { url: href } })
    },
    onChanged(callback) {
      changed.add(callback)
      return () => changed.delete(callback)
    },
    onPanelPush(callback) {
      pushes.add(callback)
      return () => pushes.delete(callback)
    }
  }
  return {
    client,
    target,
    options,
    retire() {
      retired = true
    },
    changed() {
      for (const listener of changed) {
        listener({ contentPacksChanged: false })
      }
    },
    push(push: PluginPanelPush) {
      for (const listener of pushes) {
        listener(push)
      }
    }
  }
}

export function RuntimePluginMainTab({
  tabKey,
  tabId,
  hostId
}: {
  tabKey: string
  tabId: string
  hostId?: ExecutionHostId
}) {
  const host = parseExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const catalogKey = tabKey.slice(RUNTIME_PLUGIN_TAB_PREFIX.length)
  const pluginKey = isPluginPanelTabKey(catalogKey)
    ? catalogKey.slice('plugin:'.length).split('/')[0]
    : undefined
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'unsupported' | 'unavailable'>('loading')
  const [panel, setPanel] = useState<RuntimePluginPanel | null>(null)
  const connection = useMemo(
    () => (environmentId ? createPluginPanelConnection(environmentId) : null),
    [environmentId]
  )

  useEffect(() => {
    if (!environmentId || !pluginKey || !connection) {
      setState('unavailable')
      return
    }
    let cancelled = false
    let generation = 0
    let wasReady = false
    let unsubscribe: (() => void) | undefined
    const unavailable = () => {
      if (!cancelled) {
        generation++
        setPanel(null)
        setState('unavailable')
      }
    }
    const stopRetired = onRuntimeEnvironmentsRetired((ids) => {
      if (ids.includes(environmentId)) {
        connection.retire()
        unavailable()
        unsubscribe?.()
      }
    })
    setState('loading')
    setPanel(null)
    const refresh = async () => {
      const current = ++generation
      try {
        const catalog = readRuntimeMainPluginPanels(
          await callRuntimeRpc(connection.target, 'plugins.list', undefined, connection.options)
        )
        if (!cancelled && current === generation) {
          setPanel(catalog.find((entry) => entry.tabKey === catalogKey) ?? null)
          setState('ready')
        }
      } catch {
        if (current === generation) {
          unavailable()
        }
      }
    }
    void (async () => {
      if (
        !(await runtimeEnvironmentSupportsCapability(
          environmentId,
          PLUGIN_RUNTIME_PANELS_CAPABILITY
        ))
      ) {
        if (!cancelled) {
          setState('unsupported')
        }
        return
      }
      if (cancelled) {
        return
      }
      const stream = await subscribeRuntimeRpc(
        connection.target,
        'plugins.panelPushSubscribe',
        { pluginKey },
        {
          onEvent: (result) => {
            if (cancelled) {
              return
            }
            const frame = runtimePluginPanelFrameSchema.safeParse(result)
            if (!frame.success) {
              return
            }
            if (frame.data.type === 'push') {
              if (frame.data.push.pluginKey === pluginKey) {
                connection.push(frame.data.push)
              }
            } else {
              // The host drops a panel's session with its connection, so a reconnect needs a new one.
              if (frame.data.type === 'changed' || wasReady) {
                connection.changed()
              }
              wasReady = true
              void refresh()
            }
          },
          onError: unavailable,
          onClose: unavailable
        }
      )
      if (cancelled) {
        stream.unsubscribe()
      } else {
        unsubscribe = stream.unsubscribe
      }
    })().catch(unavailable)
    return () => {
      cancelled = true
      stopRetired()
      unsubscribe?.()
    }
  }, [attempt, catalogKey, connection, environmentId, pluginKey])

  if (state === 'ready' && panel && connection) {
    return (
      <PluginPanelSurface tabKey={tabKey} tabId={tabId} panel={panel} client={connection.client} />
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <p>
        {state === 'loading'
          ? translate('plugins.runtimePanel.loading', 'Loading the host’s plugin panel…')
          : state === 'unsupported'
            ? translate(
                'plugins.runtimePanel.update',
                'Update Quirky on this host to see its plugin panels.'
              )
            : translate(
                'plugins.runtimePanel.unavailable',
                'This host’s plugin panel is unavailable.'
              )}
      </p>
      {state !== 'loading' ? (
        <Button variant="outline" size="xs" onClick={() => setAttempt((value) => value + 1)}>
          {translate('appRail.reloadPanel', 'Reload')}
        </Button>
      ) : null}
    </div>
  )
}
