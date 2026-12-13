import {
  historyMetadata,
  historyAttempt,
  historyDecision,
  historyGate,
  historyCost
} from '../fork-workstreams/pipeline-history'
import { workflowMethods } from './plugin-workflows'
import { z } from 'zod'
import { PLUGIN_EVENT_NAMES } from './plugin-manifest'
import type { PluginCapabilityKind } from './plugin-capabilities'

/**
 * Host API v0 — the separately-versioned public facade plugins call. Every
 * method carries params AND result schemas plus capability/mutation metadata;
 * handlers (bound in main) delegate to runtime services. The raw runtime-RPC
 * registry is never exposed: its methods have no result schemas and evolve at
 * internal velocity.
 *
 * This table is the single source of truth for the capability gate, the panel
 * bridge action set, and the worker SDK. Electron-free by design: desktop
 * main, headless serve, the relay conformance path, and tests all import it.
 *
 * EXPERIMENTAL: additive-only within pluginApi major 1 once frozen; no
 * stability promises before then.
 */

export const PANEL_ACTION_TEXT_MAX_LENGTH = 4096
export const PLUGIN_WORKSPACE_TERMINAL_LIMIT = 50
export const PLUGIN_WORKSPACE_LABEL_MAX_LENGTH = 512
export const PLUGIN_TERMINAL_ID_MAX_LENGTH = 1024

const workspaceReadContextParams = z.object({}).strict().optional()
const workspaceReadContextResult = z
  .object({
    branch: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
    displayName: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
    /** Terminals of the focused worktree, so callers can address a specific
     *  terminal id — the API has no "active terminal" write target. */
    terminals: z
      .array(
        z
          .object({
            id: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH)
          })
          .strict()
      )
      .max(PLUGIN_WORKSPACE_TERMINAL_LIMIT)
  })
  .strict()
  .nullable()

export const projectSetHiddenParams = z.strictObject({
  projectId: z.string().min(1).max(512),
  hidden: z.boolean()
})
const projectSetHiddenResult = z.strictObject({ hidden: z.boolean() })

const terminalSendTextParams = z.object({
  /** Explicit target. Never "the active terminal": a focus change must not
   *  redirect a delayed plugin write into another pane (design-doc rule). */
  terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH),
  text: z.string().min(1).max(PANEL_ACTION_TEXT_MAX_LENGTH),
  enter: z.boolean().default(false)
})
const terminalSendTextResult = z.object({ accepted: z.boolean() })

const notificationsShowParams = z.object({
  title: z.string().min(1).max(120),
  body: z.string().max(1000).optional()
})
const notificationsShowResult = z.object({ delivered: z.boolean() })

const RESERVED_STORAGE_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const storageKeySchema = z
  .string()
  .min(1)
  .max(256)
  .refine((key) => !RESERVED_STORAGE_KEYS.has(key), 'reserved storage key')
const pluginJsonValueSchema = z.json()
/** Caps keep per-plugin storage an honest key-value store, not a database. */
export const PLUGIN_STORAGE_VALUE_MAX_BYTES = 256 * 1024
export const PLUGIN_STORAGE_TOTAL_MAX_BYTES = 5 * 1024 * 1024
export const PLUGIN_STORAGE_KEY_LIMIT = 1024

const storageGetParams = z.object({ key: storageKeySchema })
const storageGetResult = z.object({ value: pluginJsonValueSchema })
const storageSetParams = z.object({ key: storageKeySchema, value: pluginJsonValueSchema })
const storageSetResult = z.object({ ok: z.literal(true) })
const storageDeleteParams = z.object({ key: storageKeySchema })
const storageDeleteResult = z.object({ ok: z.literal(true) })
const storageKeysParams = z.object({}).strict().optional()
const storageKeysResult = z.object({ keys: z.array(z.string()).max(PLUGIN_STORAGE_KEY_LIMIT) })

const secretsGetParams = z.object({ key: storageKeySchema })
const secretsGetResult = z.object({ value: z.string().nullable() })
const secretsSetParams = z.object({ key: storageKeySchema, value: z.string().max(64 * 1024) })
const secretsSetResult = z.object({ ok: z.literal(true) })
const secretsDeleteParams = z.object({ key: storageKeySchema })
const secretsDeleteResult = z.object({ ok: z.literal(true) })

const settingsGetParams = z.object({}).strict().optional()
const settingsGetResult = z.object({ settings: z.record(z.string(), pluginJsonValueSchema) })
const settingsSetParams = z.object({ key: storageKeySchema, value: pluginJsonValueSchema })
const settingsSetResult = z.object({ ok: z.literal(true) })

const eventsSubscribeParams = z.object({
  events: z.array(z.enum(PLUGIN_EVENT_NAMES)).min(1).max(PLUGIN_EVENT_NAMES.length)
})
const eventsSubscribeResult = z.object({ subscribed: z.array(z.enum(PLUGIN_EVENT_NAMES)) })

export const commandsInvokeParams = z.object({
  id: z.string().min(1),
  args: z.unknown().optional()
})
const commandsInvokeResult = z.object({ result: z.unknown() })

const PANEL_TOPIC_MAX_LENGTH = 64
export const panelsPublishParams = z.object({
  topic: z.string().min(1).max(PANEL_TOPIC_MAX_LENGTH),
  data: z.unknown()
})
const panelsPublishResult = z.object({ delivered: z.number().int().nonnegative() })

export const panelsOpenParams = z.object({ panelId: z.string().min(1) })
const panelsOpenResult = z.object({ opened: z.boolean() })

export const PLUGIN_SERVICE_FETCH_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export const serviceFetchParams = z.object({
  serviceId: z.string().min(1),
  path: z.string().regex(/^\/(?!\/)\S*$/, 'must start with a single "/"'),
  init: z
    .object({
      method: z.enum(PLUGIN_SERVICE_FETCH_METHODS).optional(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.string().optional()
    })
    .optional()
})
const serviceFetchResult = z.object({
  status: z.number().int(),
  headers: z.record(z.string(), z.string()),
  body: z.string()
})

export const browserOpenTabParams = z.object({
  url: z.string().min(1),
  activate: z.boolean().optional()
})
const browserOpenTabResult = z.object({ tabId: z.string().min(1) })
export const browserFocusTabParams = z.object({ tabId: z.string().min(1) })
const browserFocusTabResult = z.object({ focused: z.boolean() })

export const shellOpenExternalParams = z.object({ url: z.string().min(1) })
const shellOpenExternalResult = z.object({ opened: z.literal(true) })

export type PluginHostMethodSpec = {
  name: string
  /** pluginApi minor the method appeared in (`1.0` for the v0 set). */
  since: string
  /** Machine-readable resource boundary enforced by the host binding. */
  scope:
    | 'active-worktree'
    | 'host-project'
    | 'explicit-terminal'
    | 'plugin-private'
    | 'desktop'
    | 'host-events'
    | 'plugin-own'
    | 'desktop-links'
  /** Panel admission budget: `own-plugin` calls reach only the caller's own
   *  plugin and get the larger lane; `host` calls keep the tight one. */
  lane: 'host' | 'own-plugin'
  stability: 'experimental'
  capability: PluginCapabilityKind
  /** Mutations are audit-logged with actor `plugin:<id>`. */
  mutation: boolean
  /** Whether sandboxed panels may call this over the postMessage bridge.
   *  Workers can call every method. */
  panel: boolean
  params: z.ZodTypeAny
  result: z.ZodTypeAny
}

const spec = <P extends z.ZodTypeAny, R extends z.ZodTypeAny>(
  entry: Omit<PluginHostMethodSpec, 'params' | 'result' | 'stability' | 'lane'> & {
    lane?: PluginHostMethodSpec['lane']
    params: P
    result: R
  }
): PluginHostMethodSpec => ({ lane: 'host', ...entry, stability: 'experimental' })

const runId = z.string().min(1).max(256)
const cursor = z.string().max(128)
export const runListParams = z.strictObject({
  status: z.enum(['running', 'completed', 'stopped']).optional(),
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(100).default(50)
})
export const runSessionParams = z.strictObject({ runId, sessionId: runId })
export const runSessionResult = z.union([
  z.strictObject({
    sessionId: runId,
    folderId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
    agent: runId
  }),
  z.strictObject({ sessionId: runId, worktreeId: z.string().min(1).max(32768), agent: runId })
])
export type RunSessionTarget = z.infer<typeof runSessionResult>
export const runGetParams = z.strictObject({ runId, cursor: cursor.optional() })
const runSummary = historyMetadata.partial().extend({
  cost: historyCost.optional(),
  runId,
  workstreamId: runId,
  status: z.enum(['running', 'completed', 'stopped']),
  startedAt: z.string().max(64),
  updatedAt: z.string().max(64)
})
const runStage = z.strictObject({
  stageId: runId,
  status: z.string().max(64),
  attempts: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  gates: z.array(z.string().max(32)).max(100),
  moreGates: z.boolean(),
  cost: historyCost.optional(),
  openedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  sessions: z
    .array(historyAttempt.omit({ usage: true }).extend({ cost: historyCost }))
    .max(10)
    .optional(),
  decisions: z.array(historyDecision).max(10).optional(),
  checks: z.array(historyGate).max(10).optional()
})
export const runListResult = z.strictObject({
  runs: z.array(runSummary).max(100),
  cursor: cursor.nullable(),
  coverage: z.enum(['current', 'history', 'degraded'])
})
export const runGetResult = z.strictObject({
  run: runSummary,
  stages: z.array(runStage).max(50),
  cursor: cursor.nullable()
})

export const PLUGIN_HOST_API_V0: readonly PluginHostMethodSpec[] = [
  ...workflowMethods.map((entry) => spec(entry)),
  spec({
    name: 'pipelines.runs.session',
    since: '2.0',
    scope: 'host-project',
    capability: 'pipelines:read',
    mutation: false,
    panel: true,
    params: runSessionParams,
    result: runSessionResult
  }),
  spec({
    name: 'pipelines.runs.list',
    since: '2.0',
    scope: 'host-project',
    capability: 'pipelines:read',
    mutation: false,
    panel: false,
    params: runListParams,
    result: runListResult
  }),
  spec({
    name: 'pipelines.runs.get',
    since: '2.0',
    scope: 'host-project',
    capability: 'pipelines:read',
    mutation: false,
    panel: false,
    params: runGetParams,
    result: runGetResult
  }),
  spec({
    name: 'workspace.readContext',
    since: '1.0',
    scope: 'active-worktree',
    capability: 'workspace:read',
    mutation: false,
    panel: true,
    params: workspaceReadContextParams,
    result: workspaceReadContextResult
  }),
  spec({
    name: 'project.setHidden',
    since: '1.0',
    scope: 'host-project',
    capability: 'project:visibility',
    mutation: true,
    panel: false,
    params: projectSetHiddenParams,
    result: projectSetHiddenResult
  }),
  spec({
    name: 'terminal.sendText',
    since: '1.0',
    scope: 'explicit-terminal',
    capability: 'terminal:send',
    mutation: true,
    panel: true,
    params: terminalSendTextParams,
    result: terminalSendTextResult
  }),
  spec({
    name: 'notifications.show',
    since: '1.0',
    scope: 'desktop',
    capability: 'notifications:show',
    mutation: true,
    panel: true,
    params: notificationsShowParams,
    result: notificationsShowResult
  }),
  spec({
    name: 'storage.get',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'storage',
    mutation: false,
    panel: false,
    params: storageGetParams,
    result: storageGetResult
  }),
  spec({
    name: 'storage.set',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'storage',
    mutation: true,
    panel: false,
    params: storageSetParams,
    result: storageSetResult
  }),
  spec({
    name: 'storage.delete',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'storage',
    mutation: true,
    panel: false,
    params: storageDeleteParams,
    result: storageDeleteResult
  }),
  spec({
    name: 'storage.keys',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'storage',
    mutation: false,
    panel: false,
    params: storageKeysParams,
    result: storageKeysResult
  }),
  spec({
    name: 'secrets.get',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'secrets',
    mutation: false,
    panel: false,
    params: secretsGetParams,
    result: secretsGetResult
  }),
  spec({
    name: 'secrets.set',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'secrets',
    mutation: true,
    panel: false,
    params: secretsSetParams,
    result: secretsSetResult
  }),
  spec({
    name: 'secrets.delete',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'secrets',
    mutation: true,
    panel: false,
    params: secretsDeleteParams,
    result: secretsDeleteResult
  }),
  spec({
    name: 'settings.get',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'settings:own',
    mutation: false,
    panel: false,
    params: settingsGetParams,
    result: settingsGetResult
  }),
  spec({
    name: 'settings.set',
    since: '1.0',
    scope: 'plugin-private',
    capability: 'settings:own',
    mutation: true,
    panel: false,
    params: settingsSetParams,
    result: settingsSetResult
  }),
  spec({
    name: 'events.subscribe',
    since: '1.0',
    scope: 'host-events',
    capability: 'events:subscribe',
    mutation: false,
    panel: false,
    params: eventsSubscribeParams,
    result: eventsSubscribeResult
  }),
  spec({
    name: 'commands.invoke',
    since: '1.1',
    scope: 'plugin-own',
    lane: 'own-plugin',
    capability: 'panel:invoke',
    mutation: true,
    panel: true,
    params: commandsInvokeParams,
    result: commandsInvokeResult
  }),
  spec({
    name: 'panels.publish',
    since: '1.1',
    scope: 'plugin-own',
    capability: 'panel:invoke',
    mutation: false,
    panel: false,
    params: panelsPublishParams,
    result: panelsPublishResult
  }),
  spec({
    name: 'panels.open',
    since: '1.1',
    scope: 'plugin-own',
    lane: 'own-plugin',
    capability: 'panel:invoke',
    mutation: false,
    panel: true,
    params: panelsOpenParams,
    result: panelsOpenResult
  }),
  spec({
    name: 'service.fetch',
    since: '1.1',
    scope: 'plugin-own',
    lane: 'own-plugin',
    capability: 'service',
    mutation: true,
    panel: true,
    params: serviceFetchParams,
    result: serviceFetchResult
  }),
  spec({
    name: 'browser.openTab',
    since: '1.1',
    scope: 'desktop-links',
    capability: 'browser:open',
    mutation: true,
    panel: true,
    params: browserOpenTabParams,
    result: browserOpenTabResult
  }),
  spec({
    name: 'browser.focusTab',
    since: '1.1',
    scope: 'desktop-links',
    capability: 'browser:open',
    mutation: true,
    panel: true,
    params: browserFocusTabParams,
    result: browserFocusTabResult
  }),
  spec({
    name: 'shell.openExternal',
    since: '1.1',
    scope: 'desktop-links',
    capability: 'shell:openExternal',
    mutation: true,
    panel: true,
    params: shellOpenExternalParams,
    result: shellOpenExternalResult
  })
]

const SPEC_BY_NAME = new Map(PLUGIN_HOST_API_V0.map((entry) => [entry.name, entry]))

export function getPluginHostMethodSpec(name: string): PluginHostMethodSpec | null {
  return SPEC_BY_NAME.get(name) ?? null
}

/** Actions sandboxed panels may request over the postMessage bridge. Derived
 *  from the spec table so the panel surface can never drift from the gate. */
export const PLUGIN_PANEL_ACTIONS = PLUGIN_HOST_API_V0.filter((entry) => entry.panel).map(
  (entry) => entry.name
)

export function isPluginPanelAction(action: string): boolean {
  return PLUGIN_PANEL_ACTIONS.includes(action)
}

/** Which admission lane an action belongs to, or null for a non-panel action. */
export function getPluginPanelActionLane(action: string): 'host' | 'own-plugin' | null {
  const entry = SPEC_BY_NAME.get(action)
  return entry?.panel ? entry.lane : null
}
