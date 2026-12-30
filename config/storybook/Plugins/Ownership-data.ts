import { z } from 'zod'
import { commandsInvokeParams } from '../../../src/shared/plugins/plugin-host-api'
import type { PluginPanelActionOutcome } from '../../../src/shared/plugins/plugin-panel-bridge'
import type { StoryEnvironment } from '../environment'
import {
  actor,
  at,
  makeData,
  ownershipProjects,
  verdicts,
  type Change,
  type OwnershipData,
  type OwnershipScreen,
  type Verdict
} from './Ownership-samples'

export { ownershipChangeId, ownershipProjects, type OwnershipScreen } from './Ownership-samples'

const identifier = z.string().min(1).max(128)
const verdict = z.enum(verdicts)
const projectInput = z.strictObject({ projectKey: z.string().min(1) })
const actionInput = projectInput.extend({
  change: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('map.accept'), memberKey: identifier, digest: identifier }),
    z.strictObject({ action: z.literal('map.reject'), memberKey: identifier }),
    z.strictObject({
      action: z.literal('domain.enforce'),
      domain: identifier,
      enforced: z.boolean()
    }),
    z.strictObject({
      action: z.literal('domain.owner'),
      domain: identifier,
      agent: z.string().min(1).max(64).nullable()
    }),
    z.strictObject({ action: z.literal('consultation.set'), automatic: z.boolean() }),
    z.strictObject({ action: z.literal('rule.accept'), ruleId: identifier }),
    z.strictObject({ action: z.literal('rule.retire'), ruleId: identifier }),
    z.strictObject({
      action: z.literal('exception.add'),
      changeId: identifier,
      domain: identifier,
      basis: identifier,
      reason: z.string().trim().min(1).max(2000)
    }),
    z.strictObject({
      action: z.literal('change.assess'),
      changeId: identifier,
      verdict,
      minutes: z.number().min(0).max(100_000).nullable(),
      note: z.string().max(2000)
    }),
    z.strictObject({ action: z.literal('change.close'), changeId: identifier }),
    z.strictObject({ action: z.literal('project.delete') })
  ])
})
type Action = z.infer<typeof actionInput>['change']

function readData(data: OwnershipData) {
  const checked = data.changes.filter(({ checked: wasChecked }) => wasChecked)
  const consultations = checked.flatMap(({ domains }) =>
    domains.flatMap(({ consultation }) => consultation ?? [])
  )
  const agentChecks = checked.filter(({ domains }) =>
    domains.some(({ consultation }) => consultation?.state === 'settled')
  )
  const arm = (changes: Change[]) => {
    const verdicts: Record<Verdict, number> = {
      useful: 0,
      'false-objection': 0,
      missed: 0,
      clean: 0
    }
    const assessments = changes.flatMap(({ assessment }) => assessment ?? [])
    for (const { verdict: result } of assessments) {
      verdicts[result] += 1
    }
    return {
      changes: changes.length,
      held: changes.filter(({ held }) => held).length,
      verdicts,
      unreviewed: changes.length - assessments.length,
      reviewMinutes:
        assessments.length && assessments.every(({ minutes }) => minutes !== null)
          ? assessments.reduce((total, { minutes }) => total + (minutes ?? 0), 0)
          : null
    }
  }
  const heldFor = new Map<string, number>()
  for (const change of checked.filter(({ held }) => held)) {
    for (const reason of new Set(change.domains.flatMap(({ coverage }) => coverage.reasons))) {
      heldFor.set(reason, (heldFor.get(reason) ?? 0) + 1)
    }
  }
  return {
    ...data,
    changes: data.changes.toSorted((a, b) => b.updatedAt - a.updatedAt).slice(0, 40),
    changeCount: data.changes.length,
    report: {
      required: 5,
      reviewed: data.changes.filter(({ assessment }) => assessment !== null).length,
      withoutAgents: arm(checked.filter((change) => !agentChecks.includes(change))),
      withAgents: arm(agentChecks),
      consultations: {
        asked: consultations.length,
        woken: agentChecks.length,
        toPerson: consultations.filter(({ state }) => state === 'waiting-person').length,
        overdue: consultations.filter(({ overdue }) => overdue).length,
        ownerMs: agentChecks.length ? 94_000 : null,
        personMs: null
      },
      checks: { count: checked.length, averageMs: checked.length ? 1800 : null },
      cost: agentChecks.length
        ? { totals: [{ currency: 'USD', micros: '340000' }], quality: 'reported' }
        : { totals: [], quality: 'none' },
      heldFor: [...heldFor].map(([reason, count]) => ({ reason, count }))
    }
  }
}

const result = (value: unknown): PluginPanelActionOutcome => ({
  ok: true,
  value: { result: value }
})
const refuse = (code: string) => ({ ok: false, code, message: code })
const saved = { ok: true, value: null }

function apply(data: OwnershipData, input: Exclude<Action, { action: 'project.delete' }>) {
  switch (input.action) {
    case 'map.accept':
    case 'map.reject': {
      const proposal = data.maps.find(
        ({ state, memberKey: key }) => state === 'proposed' && key === input.memberKey
      )
      if (input.action === 'map.reject') {
        data.maps = data.maps.filter((map) => map !== proposal)
        return saved
      }
      if (!proposal || proposal.digest !== input.digest) {
        return refuse('proposal_changed')
      }
      data.maps = data.maps.filter(({ memberKey: key }) => key !== proposal.memberKey)
      data.maps.push({ ...proposal, state: 'adopted', actor })
      for (const domain of proposal.domains) {
        const existing = data.settings.domains.find(({ id }) => id === domain.id)
        if (existing) {
          Object.assign(existing, domain)
        } else {
          data.settings.domains.push({
            ...domain,
            memberKey: proposal.memberKey,
            enforced: false,
            owner: null
          })
        }
      }
      return saved
    }
    case 'rule.accept':
    case 'rule.retire': {
      const rule = data.rules.find(({ id }) => id === input.ruleId)
      if (!rule) {
        return refuse('not_found')
      }
      const domain = data.settings.domains.find(({ id }) => id === rule.domain)
      if (input.action === 'rule.accept') {
        if (!domain) {
          return refuse('unknown_domain')
        }
        rule.state = 'active'
        rule.stale = false
      } else {
        rule.state = 'retired'
      }
      rule.decidedBy = actor
      return saved
    }
    case 'domain.owner':
    case 'domain.enforce': {
      const domain = data.settings.domains.find(({ id }) => id === input.domain)
      if (!domain) {
        return refuse('unknown_domain')
      }
      if (input.action === 'domain.owner') {
        domain.owner = input.agent ? { agent: input.agent, model: null } : null
      } else {
        if (
          input.enforced &&
          data.changes.filter(
            ({ assessment, domains }) =>
              assessment && domains.some((review) => review.domain === domain.id)
          ).length < 5
        ) {
          return refuse('pilot_incomplete')
        }
        domain.enforced = input.enforced
        for (const change of data.changes) {
          for (const review of change.domains.filter((entry) => entry.domain === domain.id)) {
            review.enforced = input.enforced
          }
          change.held =
            change.status === 'open' &&
            change.domains.some(({ enforced: on, coverage }) => on && !coverage.covered)
        }
      }
      return saved
    }
    case 'consultation.set': {
      const reviewedChanges = data.changes.filter(({ assessment }) => assessment !== null).length
      if (input.automatic && reviewedChanges < 5) {
        return refuse('pilot_incomplete')
      }
      data.settings.automaticConsultation = input.automatic
      if (input.automatic) {
        data.settings.consultationTurnedOn = { actor, at, reviewedChanges }
      }
      return saved
    }
    case 'change.close':
    case 'change.assess':
    case 'exception.add': {
      const change = data.changes.find(({ id }) => id === input.changeId)
      if (!change) {
        return refuse('not_found')
      }
      if (input.action === 'change.close') {
        change.status = 'closed'
        for (const { consultation } of change.domains) {
          if (consultation && !['settled', 'withdrawn'].includes(consultation.state)) {
            consultation.state = 'withdrawn'
          }
        }
      } else if (input.action === 'change.assess') {
        if (!change.checked) {
          return refuse('not_checked')
        }
        change.assessment = {
          verdict: input.verdict,
          minutes: input.minutes,
          note: input.note,
          actor,
          at
        }
      } else {
        const domain = change.domains.find(
          (review) => review.domain === input.domain && review.basis === input.basis
        )
        if (!domain || change.unverified) {
          return refuse('change_moved')
        }
        change.exceptions.push({
          domain: domain.domain,
          reason: input.reason,
          paths: domain.pathCount,
          actor,
          at
        })
        domain.coverage = {
          covered: true,
          by: [{ kind: 'exception', reference: `exception-${change.exceptions.length}` }],
          reasons: []
        }
        change.held = change.domains.some(({ enforced, coverage }) => enforced && !coverage.covered)
      }
      return saved
    }
  }
}

export function createOwnershipSession(environment: StoryEnvironment, screen: OwnershipScreen) {
  const folder = environment.workspace === 'folder'
  const projects =
    screen === 'no-projects'
      ? []
      : [
          { key: ownershipProjects.project, label: 'Atlas' },
          { key: ownershipProjects.folder, label: 'Design notes' }
        ]
  if (folder) {
    projects.reverse()
  }
  const canManage = screen !== 'read-only' && environment.connection !== 'remote'
  const empty = screen === 'empty' || environment.data === 'empty'
  const data = new Map(
    projects.map(({ key }) => [
      key,
      makeData(screen, empty, key === ownershipProjects.folder, environment)
    ])
  )
  let failNextRead = screen === 'retry' || environment.data === 'error'
  const unavailable: PluginPanelActionOutcome = {
    ok: false,
    code: 'unavailable',
    error: 'Ownership read unavailable'
  }
  const denied: PluginPanelActionOutcome = {
    ok: false,
    code: 'capability_denied',
    error: 'scope_denied'
  }
  const malformed: PluginPanelActionOutcome = {
    ok: false,
    code: 'invalid_params',
    error: 'Invalid Ownership command parameters'
  }

  return {
    async callPanelAction({
      action,
      params
    }: {
      action: string
      params?: unknown
    }): Promise<PluginPanelActionOutcome> {
      if (action !== 'commands.invoke') {
        return {
          ok: false,
          code: 'unavailable',
          error: 'This preview only serves Ownership commands'
        }
      }
      const command = commandsInvokeParams.safeParse(params)
      if (!command.success) {
        return malformed
      }
      const { id, args } = command.data
      if (id === 'panel.projects') {
        return z.strictObject({}).safeParse(args).success
          ? result({ projects, canManage })
          : malformed
      }
      if (id === 'panel.read') {
        const request = projectInput.safeParse(args)
        if (!request.success) {
          return malformed
        }
        const project = data.get(request.data.projectKey)
        if (!project || screen === 'denied') {
          return denied
        }
        if (screen === 'loading' || environment.connection === 'reconnecting') {
          return new Promise(() => {})
        }
        if (failNextRead || environment.connection === 'offline') {
          failNextRead = false
          return unavailable
        }
        return result(readData(project))
      }
      if (id === 'panel.action') {
        const request = actionInput.safeParse(args)
        if (!request.success) {
          return result(refuse('invalid_input'))
        }
        const { projectKey, change } = request.data
        const project = data.get(projectKey)
        if (!canManage || !project || screen === 'denied') {
          return denied
        }
        if (change.action === 'project.delete') {
          data.set(
            projectKey,
            makeData(screen, true, projectKey === ownershipProjects.folder, environment)
          )
          return result(saved)
        }
        return result(apply(project, change))
      }
      return { ok: false, code: 'unknown_method', error: 'Unknown Ownership command' }
    }
  }
}
