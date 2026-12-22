/** Approval of a plugin's agents and chat views: the subjects a person decides on, what the host
 *  stores, and the host interface that serves them. */

import { z } from 'zod'
import {
  PLUGIN_AGENT_DRIVERS,
  pluginAgentInstallSchema,
  type PluginAgentHarness
} from './plugin-agent-manifest'

export const PLUGIN_APPROVAL_STATES = ['pending', 'approved', 'declined', 'changed'] as const
export const PLUGIN_APPROVAL_PROBLEMS = [
  'program-missing',
  'contract-unsupported',
  'bundled-react',
  'files-missing'
] as const

/** `id` is the harness or view id its own plugin declares. */
export const pluginApprovalSubjectSchema = z.object({
  kind: z.enum(['agent', 'view']),
  id: z.string().min(1).max(64)
})

export const pluginApprovalRowSchema = z.object({
  pluginKey: z.string().min(1),
  pluginName: z.string(),
  pluginVersion: z.string(),
  subject: pluginApprovalSubjectSchema,
  title: z.string(),
  state: z.enum(PLUGIN_APPROVAL_STATES),
  /** Null when the subject can't be approved; `problem` says why. */
  fingerprint: z.string().min(1).nullable(),
  problem: z.enum(PLUGIN_APPROVAL_PROBLEMS).optional(),
  agent: z
    .object({
      driver: z.enum(PLUGIN_AGENT_DRIVERS),
      commandLine: z.array(z.string()),
      resolvedPath: z.string().nullable(),
      previousCommandLine: z.array(z.string()).optional(),
      /** Set when the version check is more than a plain flag, or differs from the one decided on. */
      versionCommandLine: z.array(z.string()).optional(),
      previousVersionCommandLine: z.array(z.string()).optional(),
      fullAccess: z.boolean(),
      install: pluginAgentInstallSchema.optional(),
      sharedFolder: z.string().optional()
    })
    .optional(),
  view: z
    .object({
      linked: z.boolean(),
      defaultFor: z.array(z.string()),
      /** The kit major the view needs, set when this Quirky doesn't have it. */
      requiresKit: z.number().int().positive().optional()
    })
    .optional()
})

/** Strict: a decision grants trust, so nothing unread rides along. */
export const pluginApprovalDecisionSchema = z.strictObject({
  pluginKey: z.string().min(1),
  subject: pluginApprovalSubjectSchema,
  reviewedFingerprint: z.string().min(1),
  decision: z.enum(['approve', 'decline'])
})

export const pluginApprovalOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('decided'), row: pluginApprovalRowSchema }),
  z.object({ kind: z.literal('opened-in-app') })
])

export const pluginApprovalRecordSchema = z.object({
  decision: z.enum(['approved', 'declined']),
  fingerprint: z.string().min(1),
  commandLine: z.array(z.string()).optional(),
  versionCommandLine: z.array(z.string()).optional()
})

export const pluginViewOffSchema = z.object({
  fingerprint: z.string().min(1),
  reason: z.enum(['froze', 'crashed-window'])
})

export type PluginApprovalSubject = z.infer<typeof pluginApprovalSubjectSchema>
export type PluginApprovalState = (typeof PLUGIN_APPROVAL_STATES)[number]
export type PluginApprovalRow = z.infer<typeof pluginApprovalRowSchema>
export type PluginApprovalDecision = z.infer<typeof pluginApprovalDecisionSchema>
export type PluginApprovalRecord = z.infer<typeof pluginApprovalRecordSchema>
export type PluginViewOff = z.infer<typeof pluginViewOffSchema>

/** `settings.pluginApprovals`: by grant key, then by subject. */
export type PluginApprovalSettings = Record<
  string,
  Record<`agent:${string}` | `view:${string}`, PluginApprovalRecord>
>

/** `settings.chatViewByAgent` values: the built-in view, or `<grantKey>/<viewId>`. */
export type ChatViewChoice = 'builtin' | `${string}/${string}`

export type ApprovedPluginAgent = {
  agent: string
  pluginKey: string
  pluginName: string
  harness: PluginAgentHarness
  rootDir: string
  fingerprint: string
  resolvedPath: string | null
  iconDataUrl?: string
  problem?: 'program-missing' | 'changed'
}

export type PluginApprovalOutcome = z.infer<typeof pluginApprovalOutcomeSchema>

export type ApprovedPluginView = {
  viewKey: string
  pluginKey: string
  title: string
  fingerprint: string
  contentHash: string
  entryUrl: string
  styleUrl?: string
  requires: readonly string[]
  defaultFor: readonly string[]
}

// IPC plugins:approvals and RPC plugins.approvals: no params -> PluginApprovalRow[]
// IPC plugins:decideApproval and RPC plugins.decideApproval: PluginApprovalDecision -> PluginApprovalOutcome

export type PluginApprovals = {
  rows(): Promise<PluginApprovalRow[]>
  /** Storage only; callers apply the route rules. */
  decide(decision: PluginApprovalDecision): Promise<PluginApprovalRow>
  approvedAgents(): ApprovedPluginAgent[]
  approvedView(viewKey: string): ApprovedPluginView | null
  onChanged(listener: () => void): () => void
}
