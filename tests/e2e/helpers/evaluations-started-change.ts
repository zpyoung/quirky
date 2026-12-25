import {
  openDatasetFixture,
  smallCase
} from '../../../plugins/evaluations/src/contracts/dataset-fixture'
import { configurationDigest } from '../../../plugins/evaluations/src/evidence/evidence-records'
import {
  recordedStore,
  type RecordedStore
} from '../../../plugins/evaluations/src/experiments/attempt-recording'
import { advanceAnalysis } from '../../../plugins/evaluations/src/proposals/analysis-run'
import { ideaFor, TEMPLATE_AUTHOR } from '../../../plugins/evaluations/src/proposals/change-idea'
import { draftFromFinding } from '../../../plugins/evaluations/src/proposals/draft-host'
import { repeatedFailures } from '../../../plugins/evaluations/src/proposals/improvement-scene.fixture'
import { lookForPatterns } from '../../../plugins/evaluations/src/proposals/pattern-analysis'
import { refreshEvidence } from '../../../plugins/evaluations/src/proposals/proposal-advance'
import { listFindings } from '../../../plugins/evaluations/src/proposals/proposal-agent-views'
import type { ProposalCommand } from '../../../plugins/evaluations/src/proposals/proposal-command-events'
import { applyProposalCommand } from '../../../plugins/evaluations/src/proposals/proposal-commands'
import {
  OWNER,
  PARENT,
  PARENT_ARTIFACT
} from '../../../plugins/evaluations/src/proposals/proposal-fixtures'
import {
  loadProposal,
  proposalKey
} from '../../../plugins/evaluations/src/proposals/proposal-store'
import { listProposals } from '../../../plugins/evaluations/src/proposals/proposal-views'
import { authorizedWork } from '../../../plugins/evaluations/src/proposals/proposal-work'
import { sendProposalWork } from '../../../plugins/evaluations/src/proposals/proposal-work-settlement'
import { EvaluationsDb } from '../../../plugins/evaluations/src/store/evaluations-db'

const DAY_MS = 86_400_000

type Admit = Awaited<ReturnType<typeof openDatasetFixture>>['admit']

/**
 * Works in the database of the installed plugin, which opens it anew for each command. The cases are
 * public, because only the app has the key that seals private ones.
 */
export async function withStoredEvaluations(
  directory: string,
  projectKey: string,
  work: (store: RecordedStore, admit: Admit) => unknown
): Promise<void> {
  const db = new EvaluationsDb(directory)
  try {
    const fixture = await openDatasetFixture(db, projectKey)
    await work(recordedStore(fixture), fixture.admit)
  } finally {
    db.close()
  }
}

/** One faulty case for each family, and one that is right, all frozen for development. */
export function addDevelopmentCases(
  { datasets }: RecordedStore,
  admit: Admit,
  families: readonly string[]
): void {
  const add = (family: string, label: 'defect' | 'clean-control') => {
    const { facts, ...material } = smallCase(family, label)
    admit({ ...material, facts: { ...facts, answersPublishedAt: 'https://example.com/answers' } })
  }
  families.forEach((family) => add(family, 'defect'))
  add(families[0], 'clean-control')
  datasets.partitions.freeze(
    Object.fromEntries(families.map((family) => [family, 'development'] as const)),
    OWNER.id
  )
}

/**
 * Confirms a pattern and drafts a change for it. Nothing records yet which issues are related, so no
 * real run can confirm one.
 */
export async function draftChange(store: RecordedStore): Promise<void> {
  const { records, projectKey } = store
  const observed = repeatedFailures(projectKey)
  const looked = lookForPatterns(
    records,
    projectKey,
    observed,
    { trigger: 'manual', requestedBy: OWNER, window: { from: 0, to: 5_000 } },
    Date.now()
  )
  if (!looked.ok) {
    throw new Error(looked.reasons[0].code)
  }
  advanceAnalysis(records, looked.key, { now: Date.now, deadline: Infinity })
  const [finding] = listFindings(records, projectKey, { status: 'supported' }).items
  const idea = ideaFor('repeated-failure', {
    environment: 'macOS 26',
    providers: 'Model 5',
    spendLimitMicros: 40_000_000,
    attemptCostMicros: 50_000,
    until: new Date(Date.now() + 7 * DAY_MS).toISOString().slice(0, 10)
  })
  const { definition } = PARENT.configuration
  const pipelines = {
    requests: {
      verify: async () => false,
      send: async () => ({
        available: true as const,
        result: { definition: { ...definition, definition: PARENT_ARTIFACT } }
      })
    }
  }
  const drafted = idea
    ? await draftFromFinding(
        pipelines,
        store,
        { operationId: 'draft', findingId: finding.id, idea },
        { proposer: TEMPLATE_AUTHOR, observed }
      )
    : null
  if (!drafted?.ok) {
    throw new Error(JSON.stringify(drafted?.reasons))
  }
}

/** Starts the search of the approved change, as when Pipelines still has the same pipeline. */
export async function startApprovedChange(store: RecordedStore): Promise<void> {
  const { records, projectKey } = store
  const [{ id }] = listProposals(records, projectKey, {}).items
  const key = proposalKey(projectKey, id)
  // The app has looked for these runs meanwhile, and didn't find them.
  const observed = { ...repeatedFailures(projectKey), asOf: Date.now() }
  refreshEvidence(records, key, observed, Date.now())
  const apply = (command: ProposalCommand) => {
    const stored = loadProposal(records, key)
    if (!stored) {
      throw new Error('proposal_missing')
    }
    const currentParent = configurationDigest(stored.proposal.parent.configuration)
    const answer = applyProposalCommand(
      records,
      key,
      { operationId: command.type, expectedRevision: stored.revision, command },
      { actor: OWNER, facts: { currentParent, searchAvailable: true }, now: Date.now() }
    )
    if (!answer.ok) {
      throw new Error(JSON.stringify(answer.reasons))
    }
    return answer.work
  }
  apply({ type: 'queue', plan: null })
  const work = apply({ type: 'launch' })
  if (work) {
    await sendProposalWork(records, key, authorizedWork(store), work, { now: Date.now })
  }
}
