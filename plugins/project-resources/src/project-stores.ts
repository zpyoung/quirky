import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { DatabaseSync } from 'node:sqlite'
import type { ResourceContext } from './approved-projects'
import { AssociationStore } from './store/association-store'
import { AgentPolicyStore } from './store/agent-policy-store'
import { AgentSuggestionStore } from './store/agent-suggestion-store'
import { BindingStore } from './store/binding-store'
import { CollectionStore } from './store/collection-store'
import { FrozenInputStore } from './store/frozen-input-store'
import { HealthStore } from './store/health-store'
import { HomeStore } from './store/home-store'
import { MembershipStore } from './store/membership-store'
import { OperationReceipts } from './store/operation-receipts'
import { PresetRunStore } from './store/preset-run-store'
import { PresetSlotStore } from './store/preset-slot-store'
import { PresetStore } from './store/preset-store'
import { ResourceStore } from './store/resource-store'
import { ResourceUses } from './store/resource-uses'
import { openResourcesDb } from './store/resources-db'
import { StartStore } from './store/start-store'

export type Stores = {
  resources: ResourceStore
  bindings: BindingStore
  health: HealthStore
  collections: CollectionStore
  memberships: MembershipStore
  associations: AssociationStore
  uses: ResourceUses
  starts: StartStore
  presets: PresetStore
  presetSlots: PresetSlotStore
  presetRuns: PresetRunStore
  home: HomeStore
  inputs: FrozenInputStore
  agentPolicies: AgentPolicyStore
  agentSuggestions: AgentSuggestionStore
}

/** `permit` answers which projects can be read, or throws before the store is opened. */
export async function openedStore<P, V>(
  context: Pick<ResourceContext, 'profile' | 'projects'>,
  checkGeneration: () => void,
  permit: (approved: string[]) => P,
  work: (db: DatabaseSync, catalog: ProjectCatalog, permitted: P) => V
): Promise<V> {
  const directory = await context.profile.directory()
  // The grant is read last, so nothing can change between this check and the query.
  const catalog = await context.projects.catalog()
  const permitted = permit(catalog.approved)
  checkGeneration()
  const db = openResourcesDb(directory.path)
  try {
    return work(db, catalog, permitted)
  } finally {
    db.close()
  }
}

export const requireApproved = (projectKey: string) => (approved: string[]) => {
  if (!approved.includes(projectKey)) {
    throw new Error('scope_denied')
  }
}

export function storesOf(db: DatabaseSync, projectKey: string) {
  const scope = { db, projectKey, now: Date.now }
  const collections = new CollectionStore(scope)
  const resources = new ResourceStore(scope)
  const presetSlots = new PresetSlotStore(scope)
  return {
    resources,
    bindings: new BindingStore(scope, resources),
    health: new HealthStore(scope),
    collections,
    memberships: new MembershipStore(scope, collections),
    associations: new AssociationStore(scope),
    uses: new ResourceUses(scope),
    starts: new StartStore(scope),
    presets: new PresetStore(scope, presetSlots),
    presetSlots,
    presetRuns: new PresetRunStore(scope),
    home: new HomeStore(scope),
    inputs: new FrozenInputStore(scope),
    agentPolicies: new AgentPolicyStore(scope),
    agentSuggestions: new AgentSuggestionStore(scope),
    receipts: new OperationReceipts(scope)
  }
}
