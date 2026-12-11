import type {
  Decision,
  DecisionOption,
  DecisionSettlement,
  StandingRule
} from '../../shared/fork-workstreams/workstream-decision-types'
import type {
  Todo,
  Workstream,
  WorkstreamDecisionListResult,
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
    `Orchestrator: ${workstream.orchestrator.state}`,
    `Mark PRs ready for review after QA: ${workstream.settings.markReadyAfterQa === true ? 'on' : 'off'}`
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

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function describeSettlement(settlement: DecisionSettlement, seen: DecisionOption[]): string {
  const chosen =
    settlement.optionId === null
      ? null
      : (seen.find((option) => option.id === settlement.optionId) ?? null)
  const answer = chosen
    ? `${chosen.id}: ${chosen.label}`
    : (settlement.optionId ?? settlement.text ?? 'no answer')
  const cited = settlement.precedentId === null ? '' : `, citing ${settlement.precedentId}`
  const reopened = settlement.reopened ? ', reopened' : ''
  return `${oneLine(answer)} (${settlement.by}${cited}${reopened})`
}

function optionLines(options: DecisionOption[], indent: string): string[] {
  return options.map((option) => `${indent}${option.id}: ${oneLine(option.label)}`)
}

function sameOptions(left: DecisionOption[], right: DecisionOption[]): boolean {
  return (
    left.length === right.length &&
    left.every((option, index) => {
      const other = right[index]
      return other !== undefined && option.id === other.id && option.label === other.label
    })
  )
}

export function formatDecision(verb: string, decision: Decision): string {
  return `${verb} decision ${decision.number} (${decision.id}): ${decision.state}.`
}

export function formatSummarySet(result: { workstream: Workstream; stored: boolean }): string {
  const latest = result.workstream.liaisonSummaries?.at(-1)
  if (!result.stored) {
    return `Summary unchanged${latest ? `: it already matches version ${latest.version}` : ''}.`
  }
  return `Summary updated${latest ? ` to version ${latest.version} (${latest.reason})` : ''}.`
}

export function formatRule(verb: string, rule: StandingRule): string {
  return `${verb} ${rule.id}: ${oneLine(rule.text)}`
}

export function formatDecisionList(result: WorkstreamDecisionListResult): string {
  const lines = ['Decisions:']
  if (result.decisions.length === 0) {
    lines.push('  none')
  }
  for (const decision of result.decisions) {
    const floor = decision.floor === null ? '' : `  floor:${decision.floor}`
    const retired = decision.retired ? '  retired' : ''
    lines.push(
      `  #${decision.number}  ${decision.state}${floor}${retired}  ${decision.id}  ${oneLine(decision.question)}`
    )
    const { presented } = decision
    if (presented !== null && presented.question !== decision.question) {
      lines.push(`      presented as: ${oneLine(presented.question)}`)
    }
    const optionsDiffer = presented !== null && !sameOptions(presented.options, decision.options)
    if (presented !== null && optionsDiffer) {
      lines.push('      options asked:', ...optionLines(decision.options, '        '))
      lines.push('      options presented:', ...optionLines(presented.options, '        '))
    } else {
      lines.push(...optionLines(decision.options, '      '))
    }
    if (decision.settlement !== null) {
      const seen = presented?.options ?? decision.options
      lines.push(`      answer: ${describeSettlement(decision.settlement, seen)}`)
    }
  }
  lines.push('', 'Standing rules:')
  const active = result.rules.filter((rule) => rule.removedAt === null)
  if (active.length === 0) {
    lines.push('  none')
  }
  for (const rule of active) {
    lines.push(`  ${rule.id}  ${oneLine(rule.text)}`)
  }
  if (result.avatarRules !== undefined && result.avatarRules.length > 0) {
    lines.push('', 'Avatar rules (confirmed by the user):')
    for (const rule of result.avatarRules) {
      lines.push(`  ${rule.id}  ${rule.scope.kind}  ${oneLine(rule.text)}`)
    }
  }
  return lines.join('\n')
}
