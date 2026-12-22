import { defineMethod } from '../core'
import type { z } from 'zod'
import { getAppEnvironment } from '../../../../shared/app-environment'
import { SkillDeleteRequestSchema } from '../../../../shared/skill-delete-contract'
import {
  previewSkillDeleteRequest,
  runSkillDeleteRequest,
  type SkillDeleteRequestDependencies
} from '../../../skills/skill-delete/request-service'
import type { SkillDiscoveryTargetSchema } from '../../../../shared/skills'
import {
  discoverSkillsOnTarget,
  resolveSkillDiscoveryTarget
} from '../../../skills/skill-discovery-target'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { SkillsDiscoverParams } from '../../../../shared/rpc-contract/skills-params'

/** Exported so the delete plan's root rebuild resolves its target exactly the
 *  way `skills.discover` resolved the scan's. */
export function resolveDiscoveryTarget(params: z.infer<typeof SkillDiscoveryTargetSchema>) {
  return resolveSkillDiscoveryTarget(params)
}

function skillDeleteDependencies(
  runtime: Pick<QuirkyRuntimeService, 'listRepos' | 'resolveSkillDiscoveryProviderRoots'>
): SkillDeleteRequestDependencies {
  return {
    repos: () => runtime.listRepos(),
    resolveProviderRootOverrides: () => runtime.resolveSkillDiscoveryProviderRoots(),
    userDataPath: getAppEnvironment().getPath('userData')
  }
}

export const SKILL_METHODS = [
  defineMethod({
    name: 'skills.discover',
    permission: 'workspace',
    params: SkillsDiscoverParams,
    handler: async (params, { runtime }) => {
      const resolvedTarget = resolveDiscoveryTarget(params)
      return discoverSkillsOnTarget(resolvedTarget, runtime.listRepos(), {
        providerRootOverrides: await runtime.resolveSkillDiscoveryProviderRoots(),
        refresh: params.refresh === true
      })
    }
  }),
  defineMethod({
    name: 'skills.previewDelete',
    permission: 'workspace',
    params: SkillDeleteRequestSchema,
    handler: async (params, { runtime }) =>
      previewSkillDeleteRequest(
        params,
        resolveDiscoveryTarget(params.target ?? {}),
        skillDeleteDependencies(runtime)
      )
  }),
  defineMethod({
    name: 'skills.delete',
    permission: 'skills-admin',
    params: SkillDeleteRequestSchema,
    handler: async (params, { runtime }) =>
      runSkillDeleteRequest(
        params,
        resolveDiscoveryTarget(params.target ?? {}),
        skillDeleteDependencies(runtime)
      )
  })
]
