import { useMemo } from 'react'
import {
  LINEAR_AGENT_SKILL_NAMES,
  QUIRKY_LINEAR_SKILL_INSTALL_COMMAND
} from '@/lib/agent-feature-install-commands'
import { getLinearAgentSkillUpdateTarget } from '@/lib/linear-agent-skill-update-command'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/useActiveProjectSkillRuntime'

// Shared install/update wiring for Task Sources + Linear settings.
export function useLinearAgentSkillSetup(): {
  installCommand: string
  updateCommand: string
  freshnessSkillName: string | undefined
  skillInstalled: boolean
  skillLoading: boolean
  // Status surfaces (step badges, checklist pills) read this so a focus-triggered
  // rescan does not flip a known result back to "checking".
  skillChecking: boolean
  /** The scan could not vouch for "not installed", so no surface may claim it. */
  skillUnverifiable: boolean
  error: string | null
  refreshSkill: () => Promise<boolean>
} {
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  const {
    installed: skillInstalled,
    loading: skillLoading,
    settled: skillSettled,
    installedUnverifiable: skillUnverifiable,
    error: skillError,
    skills: linearSkills,
    refresh: refreshSkill
  } = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  const updateTarget = useMemo(
    () => getLinearAgentSkillUpdateTarget(linearSkills, skillInstalled),
    [linearSkills, skillInstalled]
  )

  const freshnessSkillName = activeSkillRuntime.canUseLocalSkillFreshness
    ? updateTarget.skillName
    : undefined

  return {
    installCommand: QUIRKY_LINEAR_SKILL_INSTALL_COMMAND,
    updateCommand: updateTarget.command,
    freshnessSkillName,
    skillInstalled,
    skillLoading,
    skillChecking: skillLoading && !skillSettled,
    skillUnverifiable,
    error: skillError,
    refreshSkill
  }
}
