import type { ProjectCatalog } from '@quirky/plugin-sdk'
import {
  buildEffectiveManifest,
  type AgentPolicyOverride,
  type EffectiveManifest
} from './agent-policy'
import { placesIn } from './association-target'
import { holdsCredential } from './address-credentials'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import { withdrawalsOf } from './start-checks'
import { savedTextOf } from './start-prompt'

/** What resolving a manifest needs from wherever it is asked: the stores, the catalog, the project. */
export type ManifestContext = Pick<Stores, 'inputs' | 'agentPolicies'> & {
  catalog: ProjectCatalog
  projectKey: string
}

export type ManifestOptions = {
  includeTextIds?: ReadonlySet<string>
  taskId?: string | null
  branch?: string | null
  taskRevision?: number | null
  budgetBytes?: number
}

const readCostOf = (entry: ResourceEntry): number => {
  const text = savedTextOf(entry)
  return text === null ? 0 : Buffer.byteLength(text, 'utf8')
}

/** The verified frozen copy for one binding, or why evidence cannot pass it. */
function frozenCopyOf(ctx: ManifestContext, entry: ResourceEntry) {
  const withdrawals = withdrawalsOf(ctx.catalog, ctx.projectKey)
  const { items } = ctx.inputs.list(
    { resourceId: entry.id, onlyUsable: true, limit: 5 },
    withdrawals
  )
  const copy = items.find((one) => one.bindingRevision === entry.binding.revision)
  if (!copy) {
    return null
  }
  const usable = ctx.inputs.usable(
    { id: copy.id, revision: copy.revision, digest: copy.digest },
    withdrawals
  )
  return {
    id: copy.id,
    revision: copy.revision,
    digest: copy.digest,
    valid: usable.status === 'ok',
    costBytes: Buffer.byteLength(usable.status === 'ok' ? usable.text : '', 'utf8')
  }
}

function inputsOf(
  ctx: ManifestContext,
  entries: readonly ResourceEntry[],
  options: ManifestOptions
) {
  return entries.map((entry) => ({
    id: entry.id,
    title: entry.user.label ?? entry.source.name,
    kind: entry.source.kind,
    visibility: entry.visibility,
    revision: entry.revision,
    bindingRevision: entry.binding.revision,
    includedText: options.includeTextIds?.has(entry.id) ? savedTextOf(entry) : null,
    readCostBytes: readCostOf(entry),
    frozenCopy: frozenCopyOf(ctx, entry),
    provenance: {
      savedFrom: entry.provenance.savedFrom,
      ...(entry.provenance.capturedFrom ? { capturedFrom: entry.provenance.capturedFrom } : {})
    }
  }))
}

/** Resolves resources against the policies in force at this moment. Nothing is cached. */
export function manifestOf(
  ctx: ManifestContext,
  entries: readonly ResourceEntry[],
  options: ManifestOptions = {}
): EffectiveManifest {
  const overrides: AgentPolicyOverride[] = ctx.agentPolicies.overrides()
  return buildEffectiveManifest(inputsOf(ctx, entries, options), {
    defaultPolicy: ctx.agentPolicies.default(),
    overrides,
    taskId: options.taskId ?? null,
    branch: options.branch ?? null,
    taskRevision: options.taskRevision ?? null,
    budgetBytes: options.budgetBytes,
    holdsCredential
  })
}

/**
 * The same resolution the inspector shows: required inputs are costed with the text they
 * would deliver, so an over-budget requirement pauses here exactly as it would at a start.
 */
export function manifestWithRequiredText(
  ctx: ManifestContext,
  entries: readonly ResourceEntry[],
  options: ManifestOptions = {}
): EffectiveManifest {
  const first = manifestOf(ctx, entries, options)
  const requiredIds = new Set(
    first.items.filter((item) => item.policy === 'required').map((item) => item.resourceId)
  )
  return requiredIds.size === 0
    ? first
    : manifestOf(ctx, entries, { ...options, includeTextIds: requiredIds })
}

export const normalizeBranch = (branch: string): string => branch.replace(/^refs\/heads\//, '')

/**
 * Resolves the scope a manifest is evaluated under. Trusted only: the workspace is checked
 * against the host catalog, its branch comes from the catalog's worktree record, and the
 * task scope is that verified place. A caller-supplied branch name is never believed.
 */
export function trustedScopeOf(
  ctx: ManifestContext,
  workspaceId?: string | null,
  taskId?: string | null
): { taskId: string | null; branch: string | null } {
  if (!workspaceId) {
    return { taskId: taskId ?? null, branch: null }
  }
  const places = placesIn(ctx.catalog, ctx.projectKey)
  const place =
    places.find((one) => one.id === workspaceId) ??
    places.find((one) => one.id === `worktree:${workspaceId}`)
  if (!place) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  const tree = ctx.catalog.worktrees.find((one) => `worktree:${one.id}` === place.id)
  // The place is never the task: two tasks in one workspace must not inherit each
  // other's grants. Only a launcher-supplied task identity scopes as a task.
  return { taskId: taskId ?? null, branch: tree?.branch ? normalizeBranch(tree.branch) : null }
}

/** The branches the host catalog verified for this project. Anything else may not be scoped. */
export function verifiedBranchesOf(ctx: ManifestContext): Set<string> {
  const places = new Set(placesIn(ctx.catalog, ctx.projectKey).map((place) => place.id))
  return new Set(
    ctx.catalog.worktrees.flatMap((tree) =>
      places.has(`worktree:${tree.id}`) && tree.branch ? [normalizeBranch(tree.branch)] : []
    )
  )
}

/** Past this many entries a manifest fails closed instead of silently truncating required inputs. */
export const MAX_MANIFEST_ENTRIES = 10_000

/** Every entry, paged whole. A repeated cursor or the hard bound refuses rather than cuts. */
export function allEntriesOf(
  resources: Pick<Stores['resources'], 'list'>,
  onlyIds?: readonly string[]
): ResourceEntry[] {
  const wanted = onlyIds ? new Set(onlyIds) : null
  const entries: ResourceEntry[] = []
  let cursor: string | undefined
  const seen = new Set<string>()
  for (;;) {
    const page = resources.list({ limit: 100, cursor })
    entries.push(...page.items)
    if (entries.length > MAX_MANIFEST_ENTRIES) {
      throw new ReferenceRefusal('policy_unresolved')
    }
    if (!page.nextCursor) {
      break
    }
    if (seen.has(page.nextCursor)) {
      throw new ReferenceRefusal('policy_unresolved')
    }
    seen.add(page.nextCursor)
    cursor = page.nextCursor
  }
  return wanted ? entries.filter((entry) => wanted.has(entry.id)) : entries
}
