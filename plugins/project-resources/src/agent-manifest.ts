import type { ProjectCatalog } from '@quirky/plugin-sdk'
import {
  buildEffectiveManifest,
  type AgentPolicyOverride,
  type EffectiveManifest
} from './agent-policy'
import { holdsCredential } from './address-credentials'
import type { Stores } from './project-stores'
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

/** Resolves resources against the policies in force at this moment. Nothing is cached. */
export function manifestOf(
  ctx: ManifestContext,
  entries: readonly ResourceEntry[],
  options: ManifestOptions = {}
): EffectiveManifest {
  const overrides: AgentPolicyOverride[] = ctx.agentPolicies.overrides()
  return buildEffectiveManifest(
    entries.map((entry) => ({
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
    })),
    {
      defaultPolicy: ctx.agentPolicies.default(),
      overrides,
      taskId: options.taskId ?? null,
      branch: options.branch ?? null,
      taskRevision: options.taskRevision ?? null,
      budgetBytes: options.budgetBytes,
      holdsCredential
    }
  )
}
