import type { PinnedIndex } from '../flow/pinned-index'
import type { IndexedCode } from '../mapping/indexed-code'
import {
  mappingsOf,
  readCode,
  type MappingAnswer,
  type MappingQuestion
} from '../mapping/mapping-answer'
import type { CurrentPlace, ObligationQuestion } from '../mapping/mapping-contract'
import { countedVersions, type EvaluatedLink } from '../mapping/mapping-currency'
import type { StoredMapping } from '../mapping/mapping-store'
import { askedRows, whenApproved } from '../mapping/objective-page'
import { ApprovedObligations, type Obligation } from '../mapping/obligations'
import { readApprovedScope, type ApprovedScope } from '../mapping/requirement-provider'
import { evaluateLinks } from '../mapping/requirement-rows'
import { placeKey } from '../observed-flow/span-places'
import type { Refused } from '../verification/question-target'
import { linkedFunction } from './comparable-runs'
import type { RuledLink } from './run-judge'

/** What a person confirmed about one function for one scenario. */
export type ConfirmedRule = {
  /** Null when the scenario is no longer approved. */
  obligation: Obligation | null
  requirementId: string
  scenarioId: string | null
  /** Links to the same function, the one that was decided last first. */
  links: [RuledLink, ...RuledLink[]]
  /** The function in the asked index. */
  place: CurrentPlace | null
  confirmedForEarlierCode: boolean
  /** The rule as it is compared with the code of the asked index. */
  evaluated: EvaluatedLink[]
}

const decidedLast = (a: StoredMapping, b: StoredMapping) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0)

/** The links of one workspace that count now, by the same choice that the panel makes. */
async function countedLinks(
  stored: readonly StoredMapping[],
  workspaceId: string,
  approved: { obligations: ApprovedObligations; sourceDigest: string | null },
  code: IndexedCode | null
): Promise<EvaluatedLink[]> {
  const own = stored.filter((mapping) => mapping.workspaceId === workspaceId)
  return [...countedVersions(await evaluateLinks(own, approved, code)).values()]
}

/** Two links that lead to one function say one thing about a scenario, so they are one rule. */
async function confirmedRules(
  links: readonly EvaluatedLink[],
  obligations: ApprovedObligations,
  code: IndexedCode | null
): Promise<ConfirmedRule[]> {
  const rules = new Map<string, ConfirmedRule>()
  for (const link of links.toSorted((a, b) => decidedLast(a.mapping, b.mapping))) {
    const { mapping } = link
    const { expects } = mapping
    if (!expects) {
      continue
    }
    const linked = code && linkedFunction(mapping, { obligations, sourceDigest: null }, code)
    const isFound = linked !== null && typeof linked === 'object'
    const place = isFound ? linked.now : (link.alternatives[0]?.now ?? null)
    const obligation = obligations.find(mapping)
    const key = `${obligation?.id ?? mapping.scenarioId} ${place ? placeKey(place) : mapping.id}`
    const known = rules.get(key)
    if (known) {
      known.links.push({ ...mapping, expects })
      known.evaluated.push(link)
    } else {
      rules.set(key, {
        obligation,
        requirementId: obligation?.requirement.id ?? mapping.requirementId,
        scenarioId: mapping.scenarioId,
        links: [{ ...mapping, expects }],
        place,
        confirmedForEarlierCode: isFound && linked.confirmedForEarlierCode,
        evaluated: [link]
      })
    }
    await code?.budget.breathe()
  }
  const order = new Map(obligations.list.map(({ id }, at) => [id, at]))
  const at = ({ obligation }: ConfirmedRule) =>
    (obligation && order.get(obligation.id)) ?? order.size
  return [...rules.values()].sort((a, b) => at(a) - at(b))
}

type RulesOfObjective = {
  scope: ApprovedScope
  obligations: ApprovedObligations
  /** Every link of the objective that counts in the workspace, those without a rule too. */
  links: EvaluatedLink[]
  rules: ConfirmedRule[]
  scenariosWithout: number
  /** What the code of the index was read with. */
  limits: string[]
}

/** The rules that were asked about, or a refusal when the approval has no such scenario. */
function askedRules(
  rules: readonly ConfirmedRule[],
  { list }: ApprovedObligations,
  of: ObligationQuestion,
  scope: ApprovedScope
): Pick<RulesOfObjective, 'rules' | 'scenariosWithout'> | MappingAnswer {
  const named = askedRows(
    [
      ...list.map(({ id, requirement, scenario }) => ({
        id,
        requirementId: requirement.id,
        scenarioId: scenario?.id ?? null
      })),
      ...rules.map((rule) => ({
        rule,
        requirementId: rule.requirementId,
        scenarioId: rule.scenarioId
      }))
    ],
    of,
    scope
  )
  if (!Array.isArray(named)) {
    return named
  }
  const asked = named.flatMap((one) => ('rule' in one ? [one.rule] : []))
  const ruled = new Set(asked.map(({ obligation }) => obligation?.id))
  return {
    rules: asked,
    scenariosWithout: named.filter(
      (one) => 'id' in one && one.scenarioId !== null && !ruled.has(one.id)
    ).length
  }
}

/** What the owner approved, with the rules that a person confirmed for it in this workspace. */
export async function rulesOfObjective(
  question: MappingQuestion,
  workspaceId: string,
  of: ObligationQuestion,
  index: PinnedIndex | null
): Promise<RulesOfObjective | Refused> {
  const { context, projectKey } = question
  const { objectiveId } = of
  const approved = whenApproved(
    await readApprovedScope(context, projectKey, objectiveId),
    objectiveId
  )
  if ('refusal' in approved) {
    return approved
  }
  const { scope } = approved
  const obligations = new ApprovedObligations(scope)
  const code = index && readCode(question, index)
  const links = await countedLinks(
    mappingsOf(question).ofObjective(projectKey, objectiveId),
    workspaceId,
    { obligations, sourceDigest: scope.sourceDigest },
    code
  )
  const all = await confirmedRules(links, obligations, code)
  const named = askedRules(all, obligations, of, scope)
  return 'status' in named
    ? { refusal: named }
    : { scope, obligations, links, ...named, limits: [...(code?.budget.limits ?? [])] }
}
