import { createHash } from 'node:crypto'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { resolveProjectHostSetupProjection } from '../../shared/project-host-setup-hydration'
import type { StandingRule } from '../../shared/fork-workstreams/workstream-decision-types'
import {
  avatarVisibleRules,
  type AvatarVisibleRule,
  type WorkstreamStandingRules
} from '../../shared/avatar/avatar-visible-rules'
import type { AvatarRulesResult } from '../../shared/rpc-contract/avatar-params'
import type { WorkstreamService } from '../fork-workstreams/workstream-service'
import type { RuntimeConstructionServices } from '../runtime/construction/runtime-construction-services'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { requireWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import type { AvatarRuleStore } from './avatar-rule-store'

export type WorkstreamRuleReader = Pick<WorkstreamService, 'list' | 'get'>

export type AvatarRuleReadDeps = {
  rules: Pick<AvatarRuleStore, 'listLive'>
  /** Null where this host has no workstreams. */
  workstreams: () => WorkstreamRuleReader | null
}

type LiveAvatarRules = Required<Pick<AvatarRulesResult, 'rules' | 'workstreamRules' | 'visible'>>

/** The live standing rules of every open workstream on this host, skipping one that can't be read. */
export async function readWorkstreamStandingRules(
  service: WorkstreamRuleReader | null
): Promise<WorkstreamStandingRules> {
  if (service === null) {
    return []
  }
  const summaries = await service.list({})
  return summaries.flatMap((summary) => {
    let rules: StandingRule[]
    try {
      rules = (service.get(summary.id).workstream.rules ?? []).filter(
        (rule) => rule.removedAt === null
      )
    } catch {
      return []
    }
    return rules.length === 0 ? [] : [{ workstreamId: summary.id, rules }]
  })
}

/** The one rules read the Rules view, the CLI, the seed and the avatar's own read share. */
export async function readAvatarRules(deps: AvatarRuleReadDeps): Promise<LiveAvatarRules> {
  const rules = deps.rules.listLive()
  const workstreamRules = await readWorkstreamStandingRules(deps.workstreams())
  return { rules, workstreamRules, visible: avatarVisibleRules(rules, workstreamRules) }
}

/** `readAvatarRules` over this runtime's workstreams, or none where it has no workstream service. */
export function readRuntimeAvatarRules(
  runtime: RuntimeConstructionServices,
  rules: Pick<AvatarRuleStore, 'listLive'>
): Promise<LiveAvatarRules> {
  return readAvatarRules({
    rules,
    workstreams: () => {
      try {
        return requireWorkstreamService(runtime)
      } catch {
        return null
      }
    }
  })
}

export function readAvatarProjectScopeNames(
  owner: Pick<
    QuirkyRuntimeService,
    'listVisibleRepos' | 'listProjects' | 'listVisibleProjectHostSetups'
  >,
  rules: readonly AvatarRule[]
): AvatarRulesResult['projectScopeNames'] {
  const requested = new Set<string>()
  for (const { scope } of rules) {
    if (scope.kind === 'project' && scope.id) {
      requested.add(scope.id)
    }
  }
  if (requested.size === 0) {
    return undefined
  }

  // The sidebar projection merges hosts for grouping. Resolve names before any such merge.
  const repos = owner.listVisibleRepos().filter(isRepoOnCatalogHost)
  const repoIds = new Set(repos.map(({ id }) => id))
  const setups = owner
    .listVisibleProjectHostSetups()
    .filter(
      (setup) =>
        setup.hostId === LOCAL_EXECUTION_HOST_ID &&
        !setup.runtimeOwnerEnvironmentId &&
        isRepoOnCatalogHost(setup) &&
        (!setup.repoId || repoIds.has(setup.repoId))
    )
  const ownedIds = new Set(setups.map(({ projectId }) => projectId))
  const projects = owner.listProjects().filter(({ id }) => ownedIds.has(id))
  const catalog = resolveProjectHostSetupProjection(repos, projects, setups)
  const currentIds = new Set(catalog.setups.map(({ projectId }) => projectId))
  return Object.fromEntries(
    catalog.projects
      .filter(
        ({ id, displayName }) => requested.has(id) && currentIds.has(id) && displayName.trim()
      )
      .map(({ id, displayName }) => [id, displayName])
  )
}

/** A fingerprint of what the avatar is shown, so a session can tell when its rules went stale. */
export function avatarRulesRevision(rules: readonly AvatarVisibleRule[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16)
}
