import { discoverSkills } from '../../skills/discovery'

export type BrainstormHandOffProcess = 'sdd' | 'executing-plans' | 'from-spec'

const PROCESS_INSTRUCTIONS: Record<BrainstormHandOffProcess, string> = {
  sdd: 'Use the quirk:subagent-driven-development skill',
  'executing-plans': 'Use the quirk:executing-plans skill',
  'from-spec': 'Implement from the spec'
}

/** The first message of a hand-off to a new worktree. The spec lives in the original session
 *  folder, which a new worktree does not contain, so it is named by absolute path. */
export function brainstormHandOffPrompt(
  process: BrainstormHandOffProcess,
  specPath: string
): string {
  return `${PROCESS_INSTRUCTIONS[process]}. The spec is at ${specPath}.`
}

/** SDD and executing-plans need the quirk plugin; implementing from the spec needs nothing. */
export function brainstormProcessOffered(
  process: BrainstormHandOffProcess,
  agentHasQuirk: boolean
): boolean {
  return process === 'from-spec' || agentHasQuirk
}

/** Whether the quirk plugin's skills resolve for a chat running in `cwd`. */
export async function detectQuirkSkills(cwd: string): Promise<boolean> {
  const found = await discoverSkills({
    cwd,
    names: ['subagent-driven-development'],
    sourceKinds: ['home', 'repo', 'plugin']
  })
  return found.skills.some((skill) => skill.pluginName === 'quirk')
}
