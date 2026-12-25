import { z } from 'zod'
import { forPairedDevice } from '../../packages/plugin-sdk/paired-text'
import {
  BEHAVIOR_CHANGE_KINDS,
  REQUIREMENT_REASONS,
  type BehaviorReview,
  type RequirementFindings,
  type RequirementReason,
  type RequirementResults
} from '../../shared/behavior-review/behavior-review'
import { requirementLines } from '../../shared/behavior-review/requirement-text'
import { openEnum } from '../../shared/zod-salvage'
import {
  ComparisonUnavailable,
  MAX_NAMED_PATHS,
  onlyNamedFiles,
  saysWhy,
  type AskAnalyzer,
  type BehaviorComparison
} from './behavior-comparison'
import { areStillReadable, readObservedRuns, type ObservedRuns } from './observed-runs'
import { shortened } from './one-line-text'
import { ENGLISH_REQUIREMENT_WORDS } from './requirement-words'

const MAX = {
  requirements: 8,
  scenarios: 2,
  changes: 3,
  title: 120,
  symbol: 80,
  text: 4_000
} as const
/** 25 obligations each, so a comparison that touches more links than that is told in part. */
const MAX_PAGES = 8
const count = z.number().int().nonnegative()
const changeIds = z.array(z.string())
const contradiction = z.enum(['partial', 'missing'])

/** One page of what the analyzer found. A row that can't be read must not look like no change. */
const gapsPage = z.object({
  status: z.literal('ok'),
  complete: z.boolean(),
  verification: z.object({
    state: z.string(),
    asOfMs: z.number().nullable(),
    workspaceRead: z.string().nullable()
  }),
  counts: z
    .object({
      requirements: z.object({
        total: count,
        verified: count.nullable(),
        contradicted: count.nullable()
      })
    })
    .optional(),
  requirements: z.record(
    z.string(),
    z.object({
      verified: z.boolean(),
      contradicted: contradiction.nullable(),
      recorded: openEnum(['met', 'partial', 'missing', 'unverified'], 'unverified').nullable(),
      late: z.boolean(),
      why: z.array(z.string())
    })
  ),
  obligations: z.array(
    z.object({
      requirementId: z.string(),
      scenarioId: z.string().nullable(),
      scenario: z.object({ title: z.string() }).nullish(),
      changeIds,
      unresolvedChangeIds: changeIds,
      changesOmitted: count
    })
  ),
  changes: z.record(
    z.string(),
    z.object({
      kind: openEnum(BEHAVIOR_CHANGE_KINDS, 'code_changed'),
      symbol: z.string().nullable()
    })
  ),
  compared: z
    .object({ complete: z.boolean(), unlinked: z.object({ count }).nullable() })
    .nullable(),
  cursor: z.string().nullable()
})
type GapsPage = z.infer<typeof gapsPage>
type Proof = GapsPage['requirements'][string]

const declined = z.object({ status: z.string(), reason: z.string() })

/** The workspace has nothing to check code against, so its reviews stay as they were. */
const NOTHING_APPROVED: ReadonlySet<string> = new Set([
  'no_objective',
  'requirements_unavailable',
  'not_tracked',
  'awaiting_approval'
])

/** The reasons that say more than that something failed. */
const STATES: ReadonlyMap<string, RequirementResults['state']> = new Map([
  ['objective_needed', 'objective_needed'],
  ['generation_unavailable', 'not_indexed']
])

type Read = { pages: GapsPage[]; isWhole: boolean } | { reason: string }

async function readPages(ask: AskAnalyzer, input: object): Promise<Read> {
  const pages: GapsPage[] = []
  let cursor: string | null = null
  do {
    const raw: unknown = await ask('find_verification_gaps', {
      ...input,
      ...(cursor === null ? {} : { cursor })
    })
    // One result serves every reader, and a phone may not learn where the host keeps its files.
    const answer = forPairedDevice(raw)
    const page = gapsPage.safeParse(answer)
    if (!page.success) {
      return { reason: declined.safeParse(answer).data?.reason ?? 'unreadable' }
    }
    pages.push(page.data)
    cursor = page.data.cursor
  } while (cursor !== null && pages.length < MAX_PAGES)
  return { pages, isWhole: cursor === null }
}

const isKnownReason = (reason: string): reason is RequirementReason =>
  REQUIREMENT_REASONS.some((known) => known === reason)

/** Without what the verdict or the review's own answer already says. */
const reasonsOf = ({ why }: Proof): RequirementReason[] =>
  why
    .filter((reason) => reason !== 'partly_met' && reason !== 'not_met')
    .map((reason) => (isKnownReason(reason) ? reason : 'unknown'))

const verdictOf = ({ verified, contradicted }: Proof) =>
  verified ? 'met' : (contradicted ?? 'unverified')

/** Comes first what a reviewer has to look at. */
const URGENCY = ['missing', 'partial', 'unverified', null, 'met']

type Changed = RequirementFindings['changed'][number]

function changedRequirements(pages: readonly GapsPage[], isJudged: boolean): Changed[] {
  const changes = new Map(pages.flatMap((page) => Object.entries(page.changes)))
  const proofs = new Map(pages.flatMap((page) => Object.entries(page.requirements)))
  const rows = Map.groupBy(
    pages.flatMap(({ obligations }) => obligations),
    ({ requirementId }) => requirementId
  )
  return [...rows]
    .map(([requirementId, own]): Changed => {
      const proof = proofs.get(requirementId)
      const scenarios = own.flatMap(({ scenarioId, scenario }) =>
        scenarioId !== null && scenario
          ? [{ id: shortened(scenarioId, MAX.symbol), title: shortened(scenario.title, MAX.title) }]
          : []
      )
      const cited = [...new Set(own.flatMap((row) => row.changeIds))].flatMap(
        (id) => changes.get(id) ?? []
      )
      const isOpen = isJudged && proof !== undefined && verdictOf(proof) === 'unverified'
      return {
        requirementId: shortened(requirementId, MAX.symbol),
        scenarios: scenarios.slice(0, MAX.scenarios),
        hasMoreScenarios: scenarios.length > MAX.scenarios,
        verdict: proof ? verdictOf(proof) : null,
        // A review that ran while files changed says nothing about any version of them.
        recorded: isOpen && !proof.late ? proof.recorded : null,
        why: isOpen ? reasonsOf(proof) : [],
        changes: cited.slice(0, MAX.changes).map(({ kind, symbol }) => ({
          kind,
          symbol: symbol && shortened(symbol, MAX.symbol)
        })),
        hasMoreChanges:
          cited.length > MAX.changes || own.some(({ changesOmitted }) => changesOmitted > 0),
        hasUnclearChange: own.some((row) => row.unresolvedChangeIds.length > 0)
      }
    })
    .toSorted((a, b) => URGENCY.indexOf(a.verdict) - URGENCY.indexOf(b.verdict))
}

function verificationIn({
  verification: { state, workspaceRead }
}: GapsPage): RequirementFindings['verification'] {
  switch (state === 'read' ? workspaceRead : null) {
    case 'yes':
      return 'read'
    case 'not_needed':
      return 'no_review'
    case 'timed_out':
      return 'timed_out'
    case 'failed':
      return 'unread'
    default:
      return 'unavailable'
  }
}

/** What is left of the counts of the whole objective, or null when nobody can say. */
function otherRequirements(
  { counts }: GapsPage,
  changed: readonly Changed[]
): RequirementFindings['others'] {
  const { total = 0, verified = null, contradicted = null } = counts?.requirements ?? {}
  const judged = changed.filter(({ verdict }) => verdict !== null)
  if (verified === null || contradicted === null || total <= judged.length) {
    return null
  }
  const among = (...verdicts: Changed['verdict'][]) =>
    judged.filter(({ verdict }) => verdicts.includes(verdict)).length
  return {
    contradicted: contradicted - among('partial', 'missing'),
    unverified: total - verified - contradicted - among('unverified')
  }
}

const withText = (results: Omit<RequirementResults, 'text'>): RequirementResults => ({
  ...results,
  text: requirementLines(results, ENGLISH_REQUIREMENT_WORDS).join('\n')
})

/** As many requirements as fit in the text, so that a phone and a desktop name the same ones. */
function fitting(findings: RequirementFindings): RequirementResults {
  const results = withText({ state: 'ready', findings })
  const { changed, changedOmitted } = findings
  return results.text.length <= MAX.text || changed.length === 0
    ? results
    : fitting({ ...findings, changed: changed.slice(0, -1), changedOmitted: changedOmitted + 1 })
}

const FAILED = withText({ state: 'failed' })
const READING = withText({ state: 'reading' })

/**
 * What the owner's verifier says beside one comparison, or null when there is nothing to add. The
 * verdicts are about the workspace now, and only the changes are about the two versions.
 */
async function readRequirementGaps(
  ask: AskAnalyzer,
  comparison: BehaviorComparison,
  review: BehaviorReview
): Promise<RequirementResults | null> {
  const input = {
    workspaceId: comparison.workspaceId,
    generationId: review.after.generation,
    before: { generationId: review.before.generation },
    ...onlyNamedFiles(comparison),
    show: 'changed'
  }
  let read = await readPages(ask, input)
  if ('reason' in read && read.reason === 'answer_changed') {
    // The owner approved something else, or an index was replaced, while the pages were read.
    read = await readPages(ask, input)
  }
  if ('reason' in read) {
    const { reason } = read
    return NOTHING_APPROVED.has(reason) ? null : withText({ state: STATES.get(reason) ?? 'failed' })
  }
  const { pages, isWhole } = read
  const [first] = pages
  if (!first) {
    return FAILED
  }
  const { compared, complete, verification } = first
  const found = verificationIn(first)
  const changed = changedRequirements(pages, found === 'read' || found === 'no_review')
  return fitting({
    checkedAtMs: verification.asOfMs,
    verification: found,
    complete,
    comparedComplete:
      isWhole &&
      (comparison.versions.basis === 'pinned-trees' ||
        comparison.paths.length <= MAX_NAMED_PATHS) &&
      compared !== null &&
      compared.complete &&
      // Links that couldn't be read are changes nobody could find.
      compared.unlinked !== null &&
      review.within === undefined,
    changed: changed.slice(0, MAX.requirements),
    changedOmitted: Math.max(0, changed.length - MAX.requirements),
    others: isWhole && complete ? otherRequirements(first, changed) : null,
    unlinkedChanges: compared?.unlinked?.count ?? 0
  })
}

type Known = { results: RequirementResults | null; runs: ObservedRuns | null }

const NOTHING: Known = { results: null, runs: null }

/** What runs show stays apart from the verdicts, so that an erased one can go without them. */
async function readKnown(
  ...[ask, comparison, review]: Parameters<typeof readRequirementGaps>
): Promise<Known> {
  const results = await readRequirementGaps(ask, comparison, review).catch((error: unknown) =>
    // A lost grant takes the results with it, and an older analyzer never had any.
    error instanceof ComparisonUnavailable || saysWhy(error, 'scope_denied', 'stale_generation')
      ? null
      : FAILED
  )
  if (results === null || results.state === 'objective_needed' || results.state === 'not_indexed') {
    return { results, runs: null }
  }
  // It only throws for a lost grant.
  return readObservedRuns(ask, comparison, review).then(
    (runs) => ({ results, runs }),
    () => NOTHING
  )
}

const REFRESH = { times: 10, atLeastMs: 25_000, atMostMs: 60_000 } as const
/**
 * An older answer is no longer about what the reader has in front of them. A read that takes long, and
 * that a client only starts with its next poll, still has to end before that.
 */
const SHOWN_MS = 120_000

/**
 * The last results for one comparison. Reading them has the host hash the whole workspace, so that
 * happens in the background, one at a time, and only while somebody asks.
 */
export class RequirementGaps {
  private known: (Known & { askedAt: number; tookMs: number }) | null = null
  private isReading = false

  constructor(
    private readonly comparison: BehaviorComparison,
    private readonly review: BehaviorReview,
    private readonly now: () => number
  ) {}

  private age(): number {
    return this.known ? this.now() - this.known.askedAt : Infinity
  }

  /**
   * What recorded runs show, once the analyzer said that each of them may still be read. Ask before
   * the grant is checked, and give the answer to `latest`.
   */
  async readableRuns(ask: AskAnalyzer): Promise<ObservedRuns | null> {
    const runs = this.known?.runs
    if (!runs || this.age() > SHOWN_MS) {
      return null
    }
    const isReadable = await areStillReadable(ask, runs)
    if (isReadable === false && this.known?.runs === runs) {
      this.known.runs = null
    }
    return isReadable ? runs : null
  }

  /** What is known, without a wait: whoever hands it out has only just checked the reader's grant. */
  latest(ask: AskAnalyzer, readable: ObservedRuns | null = null): RequirementResults | null {
    const { known } = this
    if (known?.results?.state === 'not_indexed') {
      // An index that was given up doesn't come back for this comparison.
      return known.results
    }
    const age = this.age()
    const { times, atLeastMs, atMostMs } = REFRESH
    if (!known || age >= Math.min(Math.max(known.tookMs * times, atLeastMs), atMostMs)) {
      this.refresh(ask)
    }
    if (!known || (known.results !== null && age > SHOWN_MS)) {
      return READING
    }
    const { results, runs } = known
    // Runs that were read after somebody asked about the last ones have to wait for the next read.
    return results && runs && runs === readable ? { ...results, observed: runs.results } : results
  }

  /** Reads them again as whoever `ask` stands for. */
  refresh(ask: AskAnalyzer): void {
    if (this.isReading) {
      return
    }
    this.isReading = true
    const askedAt = this.now()
    void readKnown(ask, this.comparison, this.review).then((known) => {
      this.known = { ...known, askedAt, tookMs: this.now() - askedAt }
      this.isReading = false
    })
  }
}
