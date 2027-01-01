import { createHash } from 'node:crypto'
import { z } from 'zod'
import { withoutHostPaths } from '@quirky/plugin-sdk/paired-text'

/** Stored policy rows carry this, so a newer plugin can tell what an older one meant. */
export const AGENT_POLICY_VERSION = 1

export const agentPolicySchema = z.enum([
  'required',
  'on-demand',
  'reference',
  'evidence',
  'human-only'
])
export type AgentPolicy = z.infer<typeof agentPolicySchema>

/** What a resource saved before policies, or only for people, gives an agent: nothing. */
export const DEFAULT_AGENT_POLICY: AgentPolicy = 'human-only'

const LEGACY_SHARED_POLICY: AgentPolicy = 'on-demand'

/** Delivered required text over this pauses for the user instead of being cut. */
export const DEFAULT_CONTEXT_BUDGET_BYTES = 12_000

export const agentPolicyScopeKindSchema = z.enum(['resource', 'task', 'branch'])
export type AgentPolicyScopeKind = z.infer<typeof agentPolicyScopeKindSchema>

/** Fields an on-demand or reference handle may name. Excerpt text is never a field here. */
export const agentVisibleFieldSchema = z.enum(['title', 'guidance', 'summary', 'question'])
export type AgentVisibleField = z.infer<typeof agentVisibleFieldSchema>

export const agentPolicyOverrideSchema = z.strictObject({
  scopeKind: agentPolicyScopeKindSchema,
  scopeId: z.string().min(1).max(200),
  policy: agentPolicySchema,
  fields: z.array(agentVisibleFieldSchema).max(2).optional(),
  revision: z.int().positive()
})
export type AgentPolicyOverride = z.infer<typeof agentPolicyOverrideSchema>

export const agentPolicyDefaultSchema = z.strictObject({
  policy: agentPolicySchema,
  version: z.int().positive()
})
export type AgentPolicyDefault = z.infer<typeof agentPolicyDefaultSchema>

export type PolicyBasis =
  | 'visibility-people'
  | 'resource'
  | 'task'
  | 'branch'
  | 'default'
  | 'visibility-agents'

export type PolicyResolution = {
  policy: AgentPolicy
  basis: PolicyBasis
  /** Revision of the row that decided it. 0 when no row did. */
  basisRevision: number
  /** Field consent from the deciding override, when it named any. */
  fields?: AgentVisibleField[]
}

const SPECIFICITY: readonly AgentPolicyScopeKind[] = ['resource', 'task', 'branch']

/**
 * The narrower denial wins: a human-only override at any applicable scope beats a
 * permissive one elsewhere, and people-only visibility can never be widened by a policy.
 * Otherwise the most specific scope decides: resource, then task, then branch, then the
 * project default, then what sharing the resource already meant.
 */
export function resolveAgentPolicy(input: {
  visibility: 'people' | 'agents'
  defaultPolicy: AgentPolicyDefault | null
  overrides: readonly AgentPolicyOverride[]
  resourceId: string
  taskId?: string | null
  branch?: string | null
}): PolicyResolution {
  if (input.visibility === 'people') {
    return { policy: 'human-only', basis: 'visibility-people', basisRevision: 0 }
  }
  const applicable = SPECIFICITY.flatMap((scopeKind) => {
    const scopeId =
      scopeKind === 'resource'
        ? input.resourceId
        : scopeKind === 'task'
          ? (input.taskId ?? null)
          : (input.branch ?? null)
    const found = input.overrides.find(
      (one) => one.scopeKind === scopeKind && one.scopeId === scopeId
    )
    return found ? [found] : []
  })
  const denial = applicable.find((one) => one.policy === 'human-only')
  const decided = denial ?? applicable[0]
  if (decided) {
    return {
      policy: decided.policy,
      basis: decided.scopeKind,
      basisRevision: decided.revision,
      ...(decided.fields ? { fields: decided.fields } : {})
    }
  }
  if (input.defaultPolicy) {
    return {
      policy: input.defaultPolicy.policy,
      basis: 'default',
      basisRevision: input.defaultPolicy.version
    }
  }
  return {
    policy: input.visibility === 'agents' ? LEGACY_SHARED_POLICY : DEFAULT_AGENT_POLICY,
    basis: 'visibility-agents',
    basisRevision: 0
  }
}

/** Callers that prove no task or branch fail closed on these, because one could narrow what they see. */
export function hasScopedOverrides(overrides: readonly AgentPolicyOverride[]): boolean {
  return overrides.some((one) => one.scopeKind !== 'resource')
}

/** Binds a handle to the revision, fields and policy revision it was offered under. */
export function agentHandleOf(input: {
  resourceId: string
  bindingRevision: number
  policyRevision: number
  fields?: readonly AgentVisibleField[]
  taskRevision?: number
}): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        AGENT_POLICY_VERSION,
        input.resourceId,
        input.bindingRevision,
        input.policyRevision,
        input.fields ?? null,
        input.taskRevision ?? null
      ])
    )
    .digest('hex')
  return `res-handle-${digest.slice(0, 32)}`
}

export type FrozenCopyRef = {
  id: string
  revision: string
  digest: string
  /** Whether the copy still verifies against its digest. */
  valid: boolean
  /** Bytes a read of this copy would deliver. */
  costBytes: number
}

export type ManifestInput = {
  id: string
  title: string
  kind: string
  visibility: 'people' | 'agents'
  revision: number
  bindingRevision: number
  /** The text the user ticked to include, or null. Read to count it, never elevated. */
  includedText: string | null
  /** Bytes one on-demand or reference read would deliver, when known. */
  readCostBytes?: number
  frozenCopy?: FrozenCopyRef | null
  /** False when the source could not be reached at resolution time. */
  available?: boolean
  provenance: { savedFrom: string; capturedFrom?: string }
}

export type ManifestDisposition =
  | 'delivered'
  | 'handle-offered'
  | 'reference-only'
  | 'evidence'
  | 'excluded'
  | 'unresolved'

export type ManifestReason =
  | 'not_included'
  | 'human_only'
  | 'people_only'
  | 'over_budget'
  | 'credentials_refused'
  | 'evidence_missing'
  | 'digest_mismatch'
  | 'unavailable'

export type ManifestItem = {
  resourceId: string
  title: string
  kind: string
  policy: AgentPolicy
  basis: PolicyBasis
  policyRevision: number
  disposition: ManifestDisposition
  reason: ManifestReason | null
  revision: number
  bindingRevision: number
  provenance: { savedFrom: string; capturedFrom?: string }
  /** Resource text is data. It is never delivered as an instruction. */
  instructionAuthority: 'none'
  /** Bytes put into the request for this resource. */
  deliveredBytes: number
  /** The reviewed text being delivered, when this item carries text. */
  text?: string
  /** Bytes one later read would deliver, for handles and evidence. */
  readCostBytes: number
  handle: string | null
  evidence: { id: string; revision: string; digest: string } | null
  /** Field consent behind the handle. Only the agent projection reads it. */
  fields?: AgentVisibleField[]
}

export type EffectiveManifest = {
  version: typeof AGENT_POLICY_VERSION
  taskId: string | null
  branch: string | null
  taskRevision: number | null
  /** The context budget the resolution was checked against. */
  budgetBytes: number
  deliveredBytes: number
  /** Required inputs that could not be supplied within the rules. Nothing was cut. */
  unresolved: { resourceId: string; reason: ManifestReason }[]
  items: ManifestItem[]
}

const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8')

/**
 * Resolves every chosen resource against the policies in force now. Required text is
 * counted against one budget and refused whole when it does not fit; evidence passes
 * only a verified frozen copy; human-only resources are excluded with their reason.
 * This is the human explanation. Agents get `agentManifestOf`, which drops exclusions.
 */
export function buildEffectiveManifest(
  resources: readonly ManifestInput[],
  resolution: {
    defaultPolicy: AgentPolicyDefault | null
    overrides: readonly AgentPolicyOverride[]
    taskId?: string | null
    branch?: string | null
    taskRevision?: number | null
    budgetBytes?: number
    holdsCredential?: (text: string) => boolean
  }
): EffectiveManifest {
  const budgetBytes = resolution.budgetBytes ?? DEFAULT_CONTEXT_BUDGET_BYTES
  const items: ManifestItem[] = []
  let deliveredBytes = 0
  for (const resource of resources) {
    const decided = resolveAgentPolicy({
      visibility: resource.visibility,
      defaultPolicy: resolution.defaultPolicy,
      overrides: resolution.overrides,
      resourceId: resource.id,
      taskId: resolution.taskId,
      branch: resolution.branch
    })
    const base: ManifestItem = {
      resourceId: resource.id,
      title: withoutHostPaths(resource.title),
      kind: resource.kind,
      policy: decided.policy,
      basis: decided.basis,
      policyRevision: decided.basisRevision,
      disposition: 'excluded',
      reason: null,
      revision: resource.revision,
      bindingRevision: resource.bindingRevision,
      provenance: resource.provenance,
      instructionAuthority: 'none',
      deliveredBytes: 0,
      readCostBytes: resource.readCostBytes ?? 0,
      handle: null,
      evidence: null,
      ...(decided.fields ? { fields: decided.fields } : {})
    }
    const handle = agentHandleOf({
      resourceId: resource.id,
      bindingRevision: resource.bindingRevision,
      policyRevision: decided.basisRevision,
      fields: decided.fields,
      taskRevision: resolution.taskRevision ?? undefined
    })
    if (decided.policy === 'human-only') {
      items.push({ ...base, reason: 'human_only' })
      continue
    }
    if (resource.visibility !== 'agents') {
      items.push({ ...base, disposition: 'unresolved', reason: 'people_only' })
      continue
    }
    if (decided.policy === 'on-demand' || decided.policy === 'reference') {
      // A resource shared before policies existed keeps its old meaning: ticked text is sent.
      const legacyText = decided.basis === 'visibility-agents' ? resource.includedText : null
      const legacyCost = legacyText === null ? 0 : bytesOf(legacyText)
      deliveredBytes += legacyCost
      items.push({
        ...base,
        disposition:
          legacyText !== null
            ? 'delivered'
            : decided.policy === 'on-demand'
              ? 'handle-offered'
              : 'reference-only',
        reason: resource.available === false ? 'unavailable' : null,
        deliveredBytes: legacyCost,
        handle,
        ...(legacyText === null ? {} : { text: legacyText })
      })
      continue
    }
    if (decided.policy === 'evidence') {
      const copy = resource.frozenCopy ?? null
      if (!copy) {
        items.push({ ...base, disposition: 'unresolved', reason: 'evidence_missing' })
      } else if (!copy.valid) {
        items.push({ ...base, disposition: 'unresolved', reason: 'digest_mismatch' })
      } else {
        items.push({
          ...base,
          disposition: 'evidence',
          readCostBytes: copy.costBytes,
          evidence: { id: copy.id, revision: copy.revision, digest: copy.digest },
          handle
        })
      }
      continue
    }
    const text = resource.includedText
    if (text === null) {
      // Nothing reviewed was offered for delivery, so there is nothing to supply.
      items.push({ ...base, disposition: 'unresolved', reason: 'not_included' })
      continue
    }
    const cost = bytesOf(text)
    if (resolution.holdsCredential?.(text)) {
      items.push({ ...base, disposition: 'unresolved', reason: 'credentials_refused' })
    } else if (deliveredBytes + cost > budgetBytes) {
      items.push({ ...base, disposition: 'unresolved', reason: 'over_budget' })
    } else if (resource.available === false && text !== null) {
      items.push({ ...base, disposition: 'unresolved', reason: 'unavailable' })
    } else {
      deliveredBytes += cost
      items.push({
        ...base,
        disposition: 'delivered',
        deliveredBytes: cost,
        handle,
        ...(text === null ? {} : { text })
      })
    }
  }
  return {
    version: AGENT_POLICY_VERSION,
    taskId: resolution.taskId ?? null,
    branch: resolution.branch ?? null,
    taskRevision: resolution.taskRevision ?? null,
    budgetBytes,
    deliveredBytes,
    unresolved: items.flatMap((item) =>
      item.disposition === 'unresolved' && item.reason
        ? [{ resourceId: item.resourceId, reason: item.reason }]
        : []
    ),
    items
  }
}

export type AgentManifestItem = {
  resourceId: string
  kind: string
  policy: AgentPolicy
  disposition: Exclude<ManifestDisposition, 'excluded' | 'unresolved'>
  revision: number
  bindingRevision: number
  instructionAuthority: 'none'
  deliveredBytes: number
  readCostBytes: number
  title?: string
  handle?: string
  evidence?: { id: string; revision: string; digest: string }
  text?: string
}

/**
 * What an agent path may see. Human-only resources leave no line, count or title here,
 * and a title only travels when the deciding override consented to that field.
 */
export function agentManifestOf(manifest: EffectiveManifest): AgentManifestItem[] {
  return manifest.items.flatMap((item) => {
    // Reference resources are found by relevance through the catalog, never offered upfront.
    if (
      item.disposition === 'excluded' ||
      item.disposition === 'unresolved' ||
      item.disposition === 'reference-only'
    ) {
      return []
    }
    const fields = item.fields
    return [
      {
        resourceId: item.resourceId,
        kind: item.kind,
        policy: item.policy,
        disposition: item.disposition,
        revision: item.revision,
        bindingRevision: item.bindingRevision,
        instructionAuthority: 'none',
        deliveredBytes: item.deliveredBytes,
        readCostBytes: item.readCostBytes,
        ...(fields === undefined || fields.includes('title') ? { title: item.title } : {}),
        ...(item.handle ? { handle: item.handle } : {}),
        ...(item.evidence ? { evidence: item.evidence } : {}),
        ...(item.text ? { text: item.text } : {})
      }
    ]
  })
}
