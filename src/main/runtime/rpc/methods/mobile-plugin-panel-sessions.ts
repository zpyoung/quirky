import { rpcCallerOperationKey } from '../rpc-caller-identity'
import { pluginClientApi } from '../../../plugins/plugin-client-protocol'
import { randomUUID } from 'node:crypto'
import {
  MOBILE_PANEL_BRIDGE_MAX_CHARS,
  MOBILE_PANEL_CATALOG_LIMIT,
  MOBILE_PANEL_CHUNK_CHARS,
  MOBILE_PANEL_HTML_MAX_CHARS,
  mobilePanelCatalogSchema
} from '../../../../shared/plugins/mobile-plugin-panel-wire'
import {
  MobilePluginPanelAction,
  MobilePluginPanelClose,
  MobilePluginPanelOpen,
  MobilePluginPanelRead
} from '../../../../shared/rpc-contract/plugins-params'
import type { PluginPanelActionOutcome } from '../../../../shared/plugins/plugin-panel-bridge'
import type { PluginListEntry } from '../../../plugins/plugin-list-projection'
import type { PluginService } from '../../../plugins/plugin-service'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'

const MAX_SESSIONS = 32
const MAX_STAGED_CHARS = 32 * 1024 * 1024
const ENTRY_READ_DEADLINE_MS = 45_000

type Session = {
  owner: string
  controllerOwner: string
  close: () => void
  staged: { html: string; offset: number; clear: () => void } | null
}

function phoneConnection(context: RpcContext): string {
  if (context.clientKind !== 'mobile' || !context.connectionId) {
    throw new Error('Plugin panels on mobile require a paired phone connection.')
  }
  return context.connectionId
}

function fitsBridge(value: unknown): boolean {
  try {
    return JSON.stringify(value).length <= MOBILE_PANEL_BRIDGE_MAX_CHARS
  } catch {
    return false
  }
}

const resultTooLarge = (): { outcome: PluginPanelActionOutcome } => ({
  outcome: {
    ok: false,
    code: 'payload_too_large',
    error: 'This result is too large for the mobile panel.'
  }
})

export function mobilePluginPanelMethods(
  serviceForCall: () => PluginService,
  projectCatalog: () => Promise<PluginListEntry[]>
) {
  const live = new Map<string, Session>()
  const keyOf = (owner: string, handle: string): string => JSON.stringify([owner, handle])
  return [
    defineMethod({
      name: 'plugins.mobile.catalog',
      params: null,
      permission: 'workspace',
      async handler(_params, context) {
        phoneConnection(context)
        const entries = await projectCatalog()
        return mobilePanelCatalogSchema.parse(
          entries
            .flatMap((entry) => {
              if (entry.pluginApi === 2 && !entry.mobileReadable) {
                return []
              }
              if (
                entry.status !== 'idle' &&
                entry.status !== 'running' &&
                entry.status !== 'restarting'
              ) {
                return []
              }
              return entry.panels
                .filter(
                  ({ location, clientApi }) =>
                    location === 'main' &&
                    (entry.pluginApi !== 2 || clientApi === 1 || pluginClientApi(context) === 2)
                )
                .map(({ id, title }) => ({
                  id,
                  title: title.slice(0, 200),
                  pluginKey: entry.pluginKey,
                  pluginName: entry.name.slice(0, 200)
                }))
            })
            .slice(0, MOBILE_PANEL_CATALOG_LIMIT)
        )
      }
    }),
    defineStreamingMethod({
      name: 'plugins.mobile.panelOpen',
      params: MobilePluginPanelOpen,
      permission: 'workspace',
      async handler(params, context, emit) {
        const owner = phoneConnection(context)
        const key = keyOf(owner, params.handle)
        if (
          live.size >= MAX_SESSIONS ||
          [...live.values()].some((session) => session.owner === owner)
        ) {
          throw new Error('Close the existing mobile plugin panel first.')
        }
        if (!context.signal || context.signal.aborted) {
          return
        }
        const signal = context.signal
        const service = serviceForCall()
        const controllerOwner = `mobile-panel:${randomUUID()}`
        let stopPush: (() => void) | undefined
        let stopChanges: (() => void) | undefined
        let done: () => void = () => undefined
        const closed = new Promise<void>((resolve) => {
          done = resolve
        })
        const close = () => {
          if (live.get(key) !== session) {
            return
          }
          live.delete(key)
          session.staged?.clear()
          service.panels.revokeOwner(controllerOwner)
          stopPush?.()
          stopChanges?.()
          signal.removeEventListener('abort', close)
          done()
        }
        const session: Session = { owner, controllerOwner, close, staged: null }
        live.set(key, session)
        signal.addEventListener('abort', close, { once: true })
        try {
          await service.whenReady()
          if (live.get(key) !== session) {
            return
          }
          const { pluginKey, panelId } = params
          let entry = await service.panels.open(
            controllerOwner,
            pluginKey,
            panelId,
            'main',
            pluginClientApi(context)
          )
          if (live.get(key) !== session) {
            service.panels.revokeOwner(controllerOwner)
            return
          }
          const occupied = [...live.values()].reduce(
            (sum, other) => sum + (other.staged?.html.length ?? 0),
            0
          )
          if (
            !entry ||
            entry.html.length > MOBILE_PANEL_HTML_MAX_CHARS ||
            occupied + entry.html.length > MAX_STAGED_CHARS
          ) {
            emit({ type: 'closed' })
            return
          }
          const { sessionToken, opensLinks } = entry
          const expired = setTimeout(() => {
            emit({ type: 'closed' })
            close()
          }, ENTRY_READ_DEADLINE_MS)
          expired.unref()
          session.staged = {
            html: entry.html,
            offset: 0,
            clear: () => {
              clearTimeout(expired)
              session.staged = null
            }
          }
          entry = null
          stopChanges = service.onChanged(() => {
            if (!service.panels.isCurrent(controllerOwner, sessionToken)) {
              emit({ type: 'closed' })
              close()
            }
          })
          stopPush = service.panelPush.subscribe((push) => {
            if (push.pluginKey === pluginKey && fitsBridge(push)) {
              emit({ type: 'push', push })
            }
          })
          emit({
            type: 'ready',
            sessionToken,
            length: session.staged.html.length,
            ...(opensLinks ? { opensLinks } : {})
          })
          await closed
        } finally {
          close()
        }
      }
    }),
    defineMethod({
      name: 'plugins.mobile.panelRead',
      params: MobilePluginPanelRead,
      permission: 'workspace',
      async handler({ handle, offset }, context) {
        const staged = live.get(keyOf(phoneConnection(context), handle))?.staged
        if (!staged || offset !== staged.offset) {
          throw new Error('This plugin panel download is no longer active.')
        }
        const text = staged.html.slice(offset, offset + MOBILE_PANEL_CHUNK_CHARS)
        staged.offset += text.length
        if (staged.offset === staged.html.length) {
          staged.clear()
        }
        return { offset, text }
      }
    }),
    defineMethod({
      name: 'plugins.mobile.panelAction',
      params: MobilePluginPanelAction,
      permission: 'workspace',
      async handler({ handle, ...call }, context): Promise<{ outcome: PluginPanelActionOutcome }> {
        const session = live.get(keyOf(phoneConnection(context), handle))
        if (!session) {
          return {
            outcome: { ok: false, code: 'unavailable', error: 'This panel is no longer open.' }
          }
        }
        if (!fitsBridge(call)) {
          return resultTooLarge()
        }
        const outcome = await serviceForCall().panels.execute(
          session.controllerOwner,
          call,
          context.caller?.kind === 'paired-device'
            ? {
                kind: context.caller.kind,
                subject: rpcCallerOperationKey(context.caller),
                clientKind: 'mobile'
              }
            : undefined
        )
        return fitsBridge(outcome) ? { outcome } : resultTooLarge()
      }
    }),
    defineMethod({
      name: 'plugins.mobile.panelClose',
      params: MobilePluginPanelClose,
      permission: 'workspace',
      async handler(params, context) {
        live.get(keyOf(phoneConnection(context), params.handle))?.close()
        return { closed: true }
      }
    })
  ] as const
}
