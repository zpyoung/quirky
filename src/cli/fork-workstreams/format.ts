import type {
  Todo,
  Workstream,
  WorkstreamSummary
} from '../../shared/fork-workstreams/workstream-types'

const RECENT_ACTIVITY_LIMIT = 10

const TODO_GLYPHS: Record<Todo['state'], string> = {
  open: '[ ]',
  'in-progress': '[~]',
  done: '[x]'
}

function formatTodo(todo: Todo): string {
  const owner = todo.ownerSessionId === null ? '' : `  (${todo.ownerSessionId})`
  return `  ${TODO_GLYPHS[todo.state]} ${todo.text}  ${todo.id}${owner}`
}

export function formatWorkstreamDetail(result: {
  workstream: Workstream
  liveWorkerCount: number
}): string {
  const { workstream, liveWorkerCount } = result
  const lines = [`${workstream.name} (${workstream.id})`]
  if (workstream.archivedAt !== null) {
    lines.push(`Archived: ${workstream.archivedAt}`)
  }
  if (workstream.tracker !== null) {
    lines.push(`Tracker: ${workstream.tracker.key}`)
  }
  lines.push(
    `Branch base: ${workstream.branchBase}`,
    `Workers ${liveWorkerCount} of ${workstream.settings.workerCap}`,
    `Orchestrator: ${workstream.orchestrator.state}`
  )

  lines.push('', 'Members:')
  if (workstream.members.length === 0) {
    lines.push('  none')
  }
  for (const member of workstream.members) {
    lines.push(
      `  ${member.repoIdentity ?? member.workspaceKey}  ${member.ownership}  ${member.branch ?? 'no branch'}`
    )
  }

  lines.push('', 'Todos:')
  if (workstream.todos.length === 0) {
    lines.push('  none')
  }
  lines.push(...workstream.todos.map(formatTodo))

  lines.push('', 'Recent activity:')
  const recent = workstream.activity.slice(-RECENT_ACTIVITY_LIMIT)
  if (recent.length === 0) {
    lines.push('  none')
  }
  for (const entry of recent) {
    lines.push(`  ${entry.at}  ${entry.summary}`)
  }
  return lines.join('\n')
}

export function formatWorkstreamChange(verb: string, workstream: Workstream): string {
  return `${verb} (${workstream.name}, ${workstream.id}).`
}

export function formatWorkstreamList(result: { workstreams: WorkstreamSummary[] }): string {
  if (result.workstreams.length === 0) {
    return 'No workstreams.'
  }
  return result.workstreams
    .map((summary) => {
      const { needsYou, working, done } = summary.rollup
      const tracker = summary.tracker === null ? '' : `  ${summary.tracker.key}`
      const archived = summary.archivedAt === null ? '' : '  archived'
      return `${summary.id}  ${summary.name}${tracker}  ${needsYou} needs you, ${working} working, ${done} done  workers ${summary.liveWorkerCount}${archived}`
    })
    .join('\n')
}

export function formatEscalation(result: { escalationId: string }): string {
  return `Escalated. Escalation id: ${result.escalationId}`
}

export function formatAttachedFile(result: { destinationPath: string }): string {
  return `Attached: ${result.destinationPath}`
}
