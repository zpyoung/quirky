// What a lead agent may hand to a specialist, and the grant Quirky keeps on the specialist's session.
// Launch and tool rules read the grant, never the brief.

import { z } from 'zod'
import {
  DELEGATION_ROUTING_ROLES,
  DELEGATION_TASK_RISKS,
  ROUTING_REASON_CODES
} from './delegation-model-routing'

const DELEGATED_TASK_KINDS = ['investigate', 'review', 'edit'] as const
export type DelegatedTaskKind = (typeof DELEGATED_TASK_KINDS)[number]

const READ_TOOLS = ['read', 'grep', 'find', 'ls'] as const
const DELEGATED_TOOLS = [...READ_TOOLS, 'edit', 'write'] as const
export type DelegatedTool = (typeof DELEGATED_TOOLS)[number]

export const DELEGATION_LIMITS = {
  tasks: 4,
  /** Tasks of one chat that may run at once. */
  running: 4,
  paths: 16,
  minutes: 15,
  budgetUsd: 5
} as const

/** The tools of a lead that already let it do what the task's tool does. */
const COVERED_BY: Record<DelegatedTool, readonly string[]> = {
  read: ['read', 'bash'],
  grep: ['grep', 'read', 'bash'],
  find: ['find', 'ls', 'bash'],
  ls: ['ls', 'find', 'bash'],
  edit: ['edit', 'write', 'bash'],
  write: ['write', 'bash']
}

const words = (max: number) => z.string().trim().min(1).max(max)

export const delegatedTaskRequestSchema = z.strictObject({
  kind: z.enum(DELEGATED_TASK_KINDS),
  title: words(80),
  question: words(8000),
  deliverable: words(1000),
  /** Files and folders of the workspace it may use; none means all of it. */
  paths: z.array(words(1024)).max(DELEGATION_LIMITS.paths).default([]),
  /** Fewer tools than its kind gets by default. */
  tools: z.array(z.enum(DELEGATED_TOOLS)).max(DELEGATED_TOOLS.length).optional(),
  /** Another model than the lead's. Routing treats it as a pin: kept or refused, never replaced. */
  model: words(256).optional(),
  /** The work's own kind for model routing. Without it, the kind above implies the role. */
  role: z.enum(DELEGATION_ROUTING_ROLES).optional(),
  /** How much a wrong or incapable model would cost here; high risk prefers models whose
   *  context and price are known. */
  risk: z.enum(DELEGATION_TASK_RISKS).optional(),
  /** The task must not run on a remote endpoint. */
  localOnly: z.boolean().optional(),
  minutes: z.number().positive().max(DELEGATION_LIMITS.minutes).default(10),
  budgetUsd: z.number().positive().max(DELEGATION_LIMITS.budgetUsd).default(1),
  /** For a review: the finished edit task it assesses. Without it, the workspace as it is. */
  reviews: words(128).optional()
})
export type DelegatedTaskRequest = z.infer<typeof delegatedTaskRequestSchema>

const treeId = z.string().regex(/^[0-9a-f]{40,64}$/)

/** What an edit task left, as Git objects of the workspace's repository. */
const delegatedProposalSchema = z.object({
  base: treeId,
  tree: treeId,
  files: z.array(z.string()),
  /** Null when it changed nothing. */
  patch: z.string().nullable()
})
export type DelegatedProposal = z.infer<typeof delegatedProposalSchema>

const delegatedTaskGrantSchema = z.object({
  taskId: words(128),
  delegationId: words(128),
  kind: z.enum(DELEGATED_TASK_KINDS),
  title: words(80),
  tools: z.array(z.enum(DELEGATED_TOOLS)),
  paths: z.array(z.string()),
  /** The copy it works in; null for the lead's own workspace, which it only reads. */
  directory: z.string().nullable(),
  deadlineAt: z.number(),
  budgetMicros: z.number().int().positive(),
  background: z.boolean(),
  reviews: z.string().nullable(),
  proposal: delegatedProposalSchema.optional(),
  /** When its lead got the results, for a delegation that can't be closed yet. */
  toldAt: z.number().optional(),
  /** How its model was chosen: role, reasons, fallback and expected cost. No prompts or paths. */
  routing: z
    .object({
      role: z.enum(DELEGATION_ROUTING_ROLES),
      source: z.enum(['pin', 'role', 'fallback', 'lead', 'disabled', 'legacy']),
      reasons: z.array(z.enum(ROUTING_REASON_CODES)),
      agent: z.string(),
      model: z.string(),
      fallbackModel: z.string().nullable(),
      expectedCostMicros: z.number().int().nonnegative().nullable()
    })
    .optional()
})
export type DelegatedTaskGrant = z.infer<typeof delegatedTaskGrantSchema>

/** Null when this build can't read it, as when a newer one wrote it: then nothing may run on it. */
export function readDelegatedTaskGrant(value: unknown): DelegatedTaskGrant | null {
  return delegatedTaskGrantSchema.safeParse(value).data ?? null
}

/** The tools of a task: what its kind may use, narrowed by the request and by what the person lets
 *  the lead use now. */
export function delegatedTools(
  { kind, tools }: Pick<DelegatedTaskRequest, 'kind' | 'tools'>,
  leadTools: readonly string[]
): DelegatedTool[] {
  const allowed: readonly DelegatedTool[] = kind === 'edit' ? DELEGATED_TOOLS : READ_TOOLS
  return allowed.filter(
    (tool) =>
      (tools === undefined || tools.includes(tool)) &&
      COVERED_BY[tool].some((lead) => leadTools.includes(lead))
  )
}

/** The kind is part of the ID, so a task whose session was never made still says what it was. */
export function delegatedTaskId(kind: DelegatedTaskKind, unique: string): string {
  return `${kind}-${unique}`
}

export function delegatedTaskKind(taskId: string): DelegatedTaskKind | null {
  return DELEGATED_TASK_KINDS.find((kind) => taskId.startsWith(`${kind}-`)) ?? null
}

const PEER_KEY = 'task:'

/** The name a task's run, card and session share. */
export function delegatedPeerKey(taskId: string): string {
  return `${PEER_KEY}${taskId}`
}

export function isDelegatedPeerKey(peerKey: string | undefined): boolean {
  return peerKey?.startsWith(PEER_KEY) === true
}
