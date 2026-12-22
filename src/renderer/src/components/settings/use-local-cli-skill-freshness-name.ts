import { QUIRKY_CLI_SKILL_NAME } from '@/lib/agent-feature-install-commands'
import { useActiveProjectSkillRuntime } from '@/hooks/useActiveProjectSkillRuntime'

export function useLocalCliSkillFreshnessName(): string | undefined {
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  return activeSkillRuntime.canUseLocalSkillFreshness ? QUIRKY_CLI_SKILL_NAME : undefined
}
