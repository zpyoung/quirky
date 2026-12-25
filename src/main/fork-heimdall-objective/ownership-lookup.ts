import { z } from 'zod'
import {
  lookupOwnership,
  type OwnershipChange,
  type OwnershipMap
} from '../../packages/plugin-sdk/ownership'
import type { AnsweredOwnership } from '../../shared/fork-heimdall-objective/ownership-assessment'
import type { OwnershipAssessment } from '../../shared/fork-heimdall-objective/ownership-review-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { requestForWorkspace } from '../plugins/workspace-provider-request'
import type { OwnershipBase } from './objective-store-ownership'
import { ownershipBaseInput, usableOwnershipMap } from './ownership-base'

const PROVIDER = { pluginKey: 'quirky.ownership', name: 'lookup', version: 1 } as const
const PROVIDER_CHANGE_LIMIT = 64
const PROVIDER_TIMEOUT_MS = 5_000
/** It has not read this commit. The map in the repository still answers for it. */
const NOT_READ_YET = 'baseline_unread'

const TokenSchema = z.string().min(1).max(1_024)
const RevisionSchema = z.number().int().positive()
const MatchSchema = z.object({
  mechanism: TokenSchema,
  relation: z.enum(['writer', 'consumer', 'competing', 'sanctioned', 'unverified']),
  via: z.array(z.enum(['behavior', 'path', 'contract'])),
  reasons: z.array(
    z.enum([
      'mapping_stale',
      'contract_version_changed',
      'behavior_ambiguous',
      'paths_unknown',
      'unlisted_paths'
    ])
  ),
  exception: z.object({ id: TokenSchema, state: z.enum(['current', 'outdated']) }).nullable()
})
const MechanismSchema = z.object({
  id: TokenSchema,
  domain: TokenSchema,
  revision: RevisionSchema,
  behavior: z.string(),
  aliases: z.array(TokenSchema),
  authority: z.object({
    modules: z.array(
      z.object({ path: z.string().min(1), declares: z.array(z.string()), digest: z.string() })
    ),
    provider: z
      .object({ plugin: TokenSchema, version: RevisionSchema, operations: z.array(TokenSchema) })
      .nullable()
  }),
  readers: z.array(z.object({ domain: TokenSchema, paths: z.array(z.string()) })),
  constraints: z.array(z.string()),
  reviewRule: z.object({ id: TokenSchema, text: z.string() }),
  exceptions: z.array(
    z.object({
      id: TokenSchema,
      paths: z.array(z.string()),
      rationale: z.string(),
      approvedBy: z.string(),
      sourceRevision: z.string(),
      mechanismRevision: RevisionSchema
    })
  ),
  freshness: z.object({
    state: z.enum(['current', 'stale']),
    reasons: z.array(
      z.object({
        code: z.enum(['evidence_missing', 'evidence_changed', 'evidence_unobserved']),
        path: z.string()
      })
    )
  })
})
/** The part of `quirky.ownership` `lookup@1` this host reads. */
const ProviderResultSchema = z.discriminatedUnion('status', [
  z.object({ version: z.literal(1), status: z.literal('denied') }),
  z.object({ version: z.literal(1), status: z.literal('unavailable'), reason: z.string() }),
  z.object({
    version: z.literal(1),
    status: z.literal('answered'),
    basis: z.object({
      map: z.object({ id: TokenSchema, revision: RevisionSchema, sourceRevision: TokenSchema }),
      commit: TokenSchema,
      grant: TokenSchema,
      records: TokenSchema
    }),
    changes: z.array(
      z.object({
        id: TokenSchema,
        status: z.enum(['mapped', 'stale', 'ambiguous', 'unmapped', 'new']),
        matches: z.array(MatchSchema)
      })
    ),
    mechanisms: z.array(MechanismSchema),
    references: z.array(z.object({ kind: TokenSchema, id: TokenSchema, domain: TokenSchema }))
  })
])
type ProviderAnswer = Extract<z.infer<typeof ProviderResultSchema>, { status: 'answered' }>

export type OwnershipLookupResult = Pick<OwnershipAssessment, 'source' | 'basis' | 'references'> & {
  answer: AnsweredOwnership | null
  /** Why an enabled owner gave no answer. Null when none is enabled: that is an ordinary setup. */
  providerProblem: string | null
}

/** Asks the enabled provider; null when there is none for this workspace. */
export type OwnershipProvider = (
  enrollment: Pick<WatcherEnrollment, 'worktreeId' | 'repoId'>,
  query: { commit: string | null; changes: readonly OwnershipChange[] }
) => Promise<unknown>

export const askOwnershipProvider: OwnershipProvider = async (enrollment, query) =>
  (
    await requestForWorkspace('quirky.heimdall', PROVIDER, enrollment, (memberKey) => ({
      version: 1,
      memberKey,
      ...query
    }))
  )?.result ?? null

async function withinTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), PROVIDER_TIMEOUT_MS)
        timer.unref()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

function mergeAnswers(answers: readonly ProviderAnswer[]): ProviderAnswer | null {
  const [first] = answers
  // The answers cover different changes, so their record digests differ even at one basis.
  const basisOf = ({ basis: { map, commit, grant } }: ProviderAnswer): string =>
    JSON.stringify([map, commit, grant])
  if (!first || answers.some((answer) => basisOf(answer) !== basisOf(first))) {
    return null
  }
  const mechanisms = new Map(
    answers.flatMap((answer) => answer.mechanisms.map((entry) => [entry.id, entry] as const))
  )
  return {
    ...first,
    changes: answers.flatMap(({ changes }) => changes),
    mechanisms: [...mechanisms.values()],
    references: answers.flatMap(({ references }) => references)
  }
}

async function askProvider(
  provider: OwnershipProvider,
  enrollment: WatcherEnrollment,
  commit: string | null,
  changes: readonly OwnershipChange[]
): Promise<{ answer: ProviderAnswer } | { problem: string | null; denied: boolean }> {
  const answers: ProviderAnswer[] = []
  for (let start = 0; start < changes.length; start += PROVIDER_CHANGE_LIMIT) {
    const raw = await provider(enrollment, {
      commit,
      changes: changes.slice(start, start + PROVIDER_CHANGE_LIMIT)
    })
    if (raw === null) {
      return { problem: null, denied: false }
    }
    const result = ProviderResultSchema.parse(raw)
    if (result.status === 'denied') {
      return { problem: null, denied: true }
    }
    if (result.status === 'unavailable') {
      return {
        problem:
          result.reason === NOT_READ_YET
            ? null
            : `it refused the question: ${result.reason.slice(0, 200)}`,
        denied: false
      }
    }
    answers.push(result)
  }
  const answer = mergeAnswers(answers)
  return answer ? { answer } : { problem: 'its records changed while it answered', denied: false }
}

function askMap(
  base: OwnershipBase,
  map: OwnershipMap,
  changes: readonly OwnershipChange[]
): Pick<OwnershipLookupResult, 'answer' | 'basis'> {
  const { project, member } = map.scope
  const input = ownershipBaseInput(base)
  const answer = lookupOwnership(
    { version: 1, project, member, input, changes },
    {
      map,
      // The host already reads this workspace; the map grants nothing more.
      grant: {
        id: 'objective-workspace',
        revision: String(map.revision),
        project,
        members: [member]
      },
      snapshot: { input, files: base.files }
    }
  )
  return answer.status === 'answered'
    ? { answer, basis: { map: answer.basis.map, commit: base.commit } }
    : { answer: null, basis: null }
}

/** Prefers the enabled provider. Without a usable answer the map at the starting commit decides. */
export async function lookupObjectiveOwnership(args: {
  provider: OwnershipProvider
  enrollment: WatcherEnrollment
  base: OwnershipBase | null
  changes: readonly OwnershipChange[]
  /** This objective already relied on the provider, so losing it is a change to ask about. */
  reliedOnProvider: boolean
}): Promise<OwnershipLookupResult> {
  const { base, changes } = args
  let providerProblem: string | null = null
  try {
    const asked = await withinTimeout(
      askProvider(args.provider, args.enrollment, base?.commit ?? null, changes)
    )
    if ('answer' in asked) {
      const { basis, references, ...answer } = asked.answer
      return {
        source: 'provider',
        answer,
        basis: { map: basis.map, commit: basis.commit },
        references: [
          ...new Set(references.map(({ kind, domain, id }) => `${kind}:${domain}:${id}`))
        ].sort(),
        providerProblem
      }
    }
    providerProblem =
      asked.denied && args.reliedOnProvider ? 'it no longer grants access' : asked.problem
  } catch (error) {
    providerProblem = error instanceof Error ? error.message.slice(0, 200) : 'request failed'
  }
  const map = usableOwnershipMap(base)
  try {
    const mapped = base && map ? askMap(base, map, changes) : { answer: null, basis: null }
    return {
      ...mapped,
      source: mapped.answer ? 'map' : 'none',
      references: [],
      providerProblem
    }
  } catch {
    return { answer: null, basis: null, source: 'none', references: [], providerProblem }
  }
}
