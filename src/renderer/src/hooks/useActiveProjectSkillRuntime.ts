import { useActiveSkillDiscoveryRuntimeTarget } from './use-active-skill-discovery-runtime-target'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

export function shouldUseLocalSkillFreshness(runtimeTarget: RuntimeClientTarget | null): boolean {
  return runtimeTarget?.kind === 'local'
}

export function useActiveProjectSkillRuntime(): { canUseLocalSkillFreshness: boolean } {
  const runtimeTarget = useActiveSkillDiscoveryRuntimeTarget()
  return { canUseLocalSkillFreshness: shouldUseLocalSkillFreshness(runtimeTarget) }
}
