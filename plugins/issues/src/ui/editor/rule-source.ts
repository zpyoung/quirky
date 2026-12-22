import type { Option } from './dom'
import type { StartWorkOptions } from './inspector-context'
import type { PanelContext } from './panel-context'

export type Starter = { id: string; name: string; yaml: string }

export const SAMPLE_WORKFLOW_YAML = `id: annotate
name: Annotate a new bug
claims_issue: false
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: annotate
steps:
  annotate:
    issue_action: { comment: "Please include reproduction steps." }
    next: end
`
type Listed = { id: string; name?: string; label?: string; baseRef?: string | null }

/** The start-work choices of this project, or null when the host would not say. */
export async function loadStartWorkOptions(
  context: PanelContext
): Promise<StartWorkOptions | null> {
  if (!context.owner) {
    return null
  }
  const reply = await context.call('workflow.options').catch(() => null)
  if (!reply) {
    return null
  }
  const options = (items: Listed[]): Option[] =>
    items.map((item) => [item.id, item.name ?? item.label ?? item.id] as const)
  const repos: Listed[] = reply.repos
  return {
    pipelines: options(reply.pipelines),
    repos: options(repos),
    agents: options(reply.agents),
    workstreams: options(reply.workstreams),
    bots: options(reply.bots),
    repoBases: new Map(repos.flatMap((repo) => (repo.baseRef ? [[repo.id, repo.baseRef]] : []))),
    unavailable: reply.unavailable
  }
}
