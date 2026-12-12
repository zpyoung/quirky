import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import { discoverSkillsForRuntimeTarget } from '@/runtime/runtime-skills-client'

/** Skill names the pipeline host's launch check accepts; a host without `pipeline.stageSkills`
 *  falls back to bare discovery names, which omit Claude plugin skills. */
export async function loadStageSkillNames(): Promise<string[]> {
  const bridge = getWorkstreamsBridge()
  if (bridge && typeof bridge.pipelineStageSkills === 'function') {
    const listed = await bridge.pipelineStageSkills().catch(() => null)
    if (listed) {
      return listed.skills
    }
  }
  const result = await discoverSkillsForRuntimeTarget({ kind: 'local' } as const)
  return result.skills.map((skill) => skill.name)
}
