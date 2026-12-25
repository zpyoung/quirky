import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { Consultation } from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'

const MAX_STARTS = 10

type Start = { path: string; symbol?: string }

const count = z.int().nonnegative()

/** Tolerant, since Code Intelligence is updated on its own. */
const consumersAnswer = z.object({
  status: z.string(),
  reason: z.string().optional(),
  consumers: z.array(
    z.object({
      id: z.string(),
      start: count,
      status: z.string(),
      test: z.boolean().optional(),
      citation: z.object({
        path: z.string(),
        range: z.tuple([count, count, count, count]),
        contentDigest: z.string()
      })
    })
  ),
  notFound: z.array(count),
  complete: z.boolean()
})

/** What the asked behaviors declare, or the changed files where no behavior is mapped. */
function askedStarts(ledger: ProjectLedger, asked: Consultation): Start[] {
  const change = ledger.changes.get(asked.changeId)
  const map = change && ledger.adoptedMap(change.memberKey)?.map
  const named = new Set(asked.agreed.map(({ mechanism }) => mechanism))
  const declared = (map?.mechanisms ?? [])
    .filter(({ id }) => named.has(id))
    .flatMap(({ authority }) => authority.modules)
    .flatMap(({ path, declares }) => declares.map((symbol) => ({ path, symbol })))
  if (declared.length > 0) {
    return declared
  }
  const requirement = change?.requirements.find(
    ({ domain, basis }) => domain === asked.domain && basis === asked.basis
  )
  return [...new Set(requirement?.items.flatMap(({ paths }) => paths))].map((path) => ({ path }))
}

/** Who depends on what an owner is asked about. Evidence only: no rule, check or answer reads it. */
export async function readAffectedConsumers(
  requests: Pick<Context['requests'], 'send'>,
  ledger: ProjectLedger,
  asked: Consultation
) {
  const known = askedStarts(ledger, asked)
  const starts = known.slice(0, MAX_STARTS)
  const unavailable = (reason: string) => ({ status: 'unavailable', reason, starts })
  if (starts.length === 0) {
    return unavailable('nothing_to_ask')
  }
  try {
    const answer = await requests.send({
      pluginKey: 'quirky.code-intelligence',
      name: 'affected_consumers',
      version: 1,
      projectKey: ledger.projectKey,
      // An old index would leave out what the change did.
      input: { index: { workspaceId: asked.workspaceId }, requireCurrent: true, starts }
    })
    if (!answer.available) {
      return unavailable(answer.reason)
    }
    const found = consumersAnswer.parse(answer.result)
    return { ...found, starts, complete: found.complete && known.length === starts.length }
  } catch (error) {
    const denied = error instanceof Error && error.message.includes('scope_denied')
    return unavailable(denied ? 'not_granted' : 'failed')
  }
}
