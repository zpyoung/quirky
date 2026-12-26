import { randomUUID } from 'node:crypto'
import type { Context, ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { REVIEWS_REQUIRED, reviewedChanges } from '../pilot/pilot-report'
import { STARTER_DOMAINS } from '../pilot/starter-domains'
import { bareWorkspaceId, resolveWorkspace } from '../repository/workspace-members'
import {
  isOwnershipMap,
  verdictSchema,
  type AdoptedMap,
  type DomainPaths,
  type Rule
} from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'
import { covers } from './change-requirements'
import { OwnershipRefusal } from './review-scope'
import { digestOf, guidanceOf } from './mapped-guidance'

const id = z.string().min(1).max(128)

/** Everything here is a person's decision, so only the desktop app on the owning host sends it. */
export const administration = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('map.accept'), memberKey: id, digest: id }),
  z.strictObject({ action: z.literal('map.reject'), memberKey: id }),
  z.strictObject({ action: z.literal('domain.enforce'), domain: id, enforced: z.boolean() }),
  z.strictObject({
    action: z.literal('domain.owner'),
    domain: id,
    agent: z.string().min(1).max(64).nullable()
  }),
  z.strictObject({ action: z.literal('consultation.set'), automatic: z.boolean() }),
  z.strictObject({ action: z.literal('rule.accept'), ruleId: id }),
  z.strictObject({ action: z.literal('rule.retire'), ruleId: id }),
  z.strictObject({
    action: z.literal('exception.add'),
    changeId: id,
    domain: id,
    basis: id,
    reason: z.string().trim().min(1).max(2000)
  }),
  z.strictObject({
    action: z.literal('change.assess'),
    changeId: id,
    verdict: verdictSchema,
    minutes: z.number().min(0).max(100_000).nullable(),
    note: z.string().max(2000)
  }),
  z.strictObject({ action: z.literal('change.close'), changeId: id })
])
export type Administration = z.infer<typeof administration>

export function closeChange(ledger: ProjectLedger, changeId: string, now: number): void {
  const change = ledger.changes.get(changeId)
  if (!change) {
    throw new OwnershipRefusal('not_found', 'No change has that ID in this project.')
  }
  ledger.transaction(() => {
    ledger.changes.put(change.id, { ...change, status: 'closed', updatedAt: now })
    for (const entry of ledger.consultations.list()) {
      if (entry.changeId === change.id && !['settled', 'withdrawn'].includes(entry.state)) {
        ledger.moveConsultation(entry, { state: 'withdrawing' })
      }
    }
  })
}

export async function proposeMap(
  ledger: ProjectLedger,
  context: Pick<Context, 'workspaces'>,
  catalog: ProjectCatalog,
  input: {
    workspaceId: string
    path: string
    integrationRef: string
    domains: DomainPaths[] | null
    actor: string
  },
  now: number
) {
  const member = resolveWorkspace(catalog, ledger.projectKey, input.workspaceId)
  if (!member) {
    throw new OwnershipRefusal('scope_denied', 'That workspace is not in this project.')
  }
  const file = await context.workspaces.readFile({
    projectKey: ledger.projectKey,
    workspaceId: bareWorkspaceId(member.workspaceId),
    relativePath: input.path
  })
  if (!file.found) {
    throw new OwnershipRefusal('not_found', 'That workspace has no file at this path.')
  }
  let source: unknown
  try {
    source = JSON.parse(file.content)
  } catch {
    source = null
  }
  if (!isOwnershipMap(source)) {
    throw new OwnershipRefusal('invalid_map', 'That file is not a version 1 ownership map.')
  }
  const map = {
    ...source,
    scope: { project: ledger.projectKey, member: { key: member.memberKey, host: 'local' } }
  }
  const named = new Set(map.mechanisms.map(({ domain }) => domain))
  const domains = input.domains ?? STARTER_DOMAINS.filter((domain) => named.has(domain.id))
  ledger.maps.put(`proposed:${member.memberKey}`, {
    state: 'proposed',
    map,
    memberKey: member.memberKey,
    integrationRef: member.kind === 'git' ? input.integrationRef : null,
    domains,
    path: input.path,
    actor: input.actor,
    at: now
  })
  return {
    memberKey: member.memberKey,
    map: { id: map.id, revision: map.revision, sourceRevision: map.sourceRevision },
    domains: domains.map(({ id: domain }) => domain),
    next: 'A person accepts it in the Ownership panel.'
  }
}

export function mapDigest(entry: AdoptedMap): string {
  return digestOf([entry.map, entry.domains, entry.integrationRef])
}

function acceptMap(
  ledger: ProjectLedger,
  input: { memberKey: string; digest: string },
  actor: string,
  now: number
): void {
  const proposed = ledger.maps.get(`proposed:${input.memberKey}`)
  if (!proposed || mapDigest(proposed) !== input.digest) {
    throw new OwnershipRefusal('proposal_changed', 'The proposal changed. Read it again.')
  }
  const { domains, ...settings } = ledger.settings()
  const taken = domains.find(
    (domain) =>
      domain.memberKey !== input.memberKey && proposed.domains.some(({ id }) => id === domain.id)
  )
  if (taken) {
    throw new OwnershipRefusal(
      'domain_taken',
      `Another repository in this project already has a domain called ${taken.id}.`
    )
  }
  ledger.transaction(() => {
    ledger.maps.put(`adopted:${input.memberKey}`, { ...proposed, state: 'adopted', actor, at: now })
    ledger.maps.delete(`proposed:${input.memberKey}`)
    // A domain the new map leaves out stays, so accepting a map can't switch enforcement off.
    ledger.saveSettings({
      ...settings,
      domains: [
        ...domains.map((domain) => ({
          ...domain,
          ...proposed.domains.find(({ id }) => id === domain.id)
        })),
        ...proposed.domains
          .filter(({ id }) => !domains.some((domain) => domain.id === id))
          .map((paths) => ({ ...paths, memberKey: input.memberKey, enforced: false, owner: null }))
      ]
    })
  })
}

export function proposeRule(
  ledger: ProjectLedger,
  input: Pick<Rule, 'domain' | 'text' | 'paths' | 'mechanisms'> & { actor: string },
  now: number
): Rule {
  const domain = ledger.settings().domains.find(({ id: known }) => known === input.domain)
  if (!domain) {
    throw new OwnershipRefusal('unknown_domain', 'That domain is not set up in this project.')
  }
  const mechanisms = ledger.adoptedMap(domain.memberKey)?.map.mechanisms ?? []
  if (
    input.paths.length + input.mechanisms.length === 0 ||
    !input.paths.every((path) => domain.roots.some((root) => covers(root, path))) ||
    !input.mechanisms.every((name) =>
      mechanisms.some((entry) => entry.id === name && entry.domain === domain.id)
    )
  ) {
    throw new OwnershipRefusal(
      'outside_domain',
      'A rule names files under the domain, or behaviors the domain owns.'
    )
  }
  const ruleId = `rule-${randomUUID()}`
  return ledger.rules.put(ruleId, {
    id: ruleId,
    domain: input.domain,
    state: 'proposed',
    text: input.text,
    paths: input.paths,
    mechanisms: input.mechanisms,
    basis: [],
    proposedBy: input.actor,
    decidedBy: null,
    at: now
  })
}

function requireReviews(count: number, what: string): void {
  if (count < REVIEWS_REQUIRED) {
    throw new OwnershipRefusal(
      'pilot_incomplete',
      `Review ${REVIEWS_REQUIRED} checked changes before you turn on ${what}. You have ${count}.`
    )
  }
}

export function administer(
  ledger: ProjectLedger,
  input: Administration,
  actor: string,
  now: number
): void {
  const settings = ledger.settings()
  const changeDomain = (domain: string, patch: Partial<(typeof settings.domains)[number]>) => {
    if (!settings.domains.some((entry) => entry.id === domain)) {
      throw new OwnershipRefusal('unknown_domain', 'That domain is not set up in this project.')
    }
    ledger.saveSettings({
      ...settings,
      domains: settings.domains.map((entry) =>
        entry.id === domain ? { ...entry, ...patch } : entry
      )
    })
  }
  const change = (changeId: string) => {
    const found = ledger.changes.get(changeId)
    if (!found) {
      throw new OwnershipRefusal('not_found', 'No change has that ID in this project.')
    }
    return found
  }
  const rule = (ruleId: string) => {
    const found = ledger.rules.get(ruleId)
    if (!found) {
      throw new OwnershipRefusal('not_found', 'No rule has that ID in this project.')
    }
    return found
  }
  switch (input.action) {
    case 'map.accept':
      return acceptMap(ledger, input, actor, now)
    case 'map.reject':
      return ledger.maps.delete(`proposed:${input.memberKey}`)
    case 'domain.enforce':
      if (input.enforced) {
        requireReviews(reviewedChanges(ledger.changes.list(), input.domain), 'enforcement here')
      }
      return changeDomain(input.domain, { enforced: input.enforced })
    case 'domain.owner':
      return changeDomain(input.domain, {
        owner: input.agent ? { agent: input.agent, model: null } : null
      })
    case 'consultation.set': {
      const reviewed = reviewedChanges(ledger.changes.list())
      if (input.automatic) {
        requireReviews(reviewed, 'automatic consultation')
      }
      ledger.saveSettings({
        ...settings,
        automaticConsultation: input.automatic,
        consultationTurnedOn: input.automatic
          ? { actor, at: now, reviewedChanges: reviewed }
          : settings.consultationTurnedOn
      })
      return
    }
    case 'rule.accept': {
      const found = rule(input.ruleId)
      const domain = settings.domains.find(({ id: known }) => known === found.domain)
      const mechanisms = domain ? ledger.adoptedMap(domain.memberKey)?.map.mechanisms : undefined
      if (!domain || !mechanisms) {
        throw new OwnershipRefusal('unknown_domain', 'That domain is not set up in this project.')
      }
      ledger.rules.put(found.id, {
        ...found,
        state: 'active',
        basis: mechanisms.filter((entry) => entry.domain === domain.id).map(guidanceOf),
        decidedBy: actor,
        at: now
      })
      return
    }
    case 'rule.retire': {
      const found = rule(input.ruleId)
      ledger.rules.put(found.id, { ...found, state: 'retired', decidedBy: actor, at: now })
      return
    }
    case 'exception.add': {
      const found = change(input.changeId)
      const requirement = found.requirements.find(
        ({ domain, basis }) => domain === input.domain && basis === input.basis
      )
      if (!requirement || found.unverified) {
        throw new OwnershipRefusal('change_moved', 'The change moved on. Check it again.')
      }
      ledger.changes.put(found.id, {
        ...found,
        exceptions: [
          ...found.exceptions,
          {
            domain: input.domain,
            basis: input.basis,
            paths: [...new Set(requirement.items.flatMap(({ paths }) => paths))],
            actor,
            reason: input.reason,
            at: now
          }
        ]
      })
      return
    }
    case 'change.assess': {
      const found = change(input.changeId)
      if (found.checks.count === 0) {
        throw new OwnershipRefusal('not_checked', 'Check the change before you review the result.')
      }
      const { verdict, minutes, note } = input
      ledger.changes.put(found.id, {
        ...found,
        assessment: { verdict, minutes, note, actor, at: now }
      })
      return
    }
    case 'change.close':
      closeChange(ledger, input.changeId, now)
      ledger.personalCloses.put(input.changeId, { actor, at: now })
  }
}
