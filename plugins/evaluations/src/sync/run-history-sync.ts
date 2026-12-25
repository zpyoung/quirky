import {
  ChangeCursorExpired,
  ObservationDeadline,
  ProviderUnavailable,
  RunDetailUnavailable,
  type PipelineRunClient,
  type ProviderProblem
} from '../pipeline-run-client'
import { ObservationPaused, type RunObservations } from '../store/run-observations'

// Late usage changes a run's cost without an event or a new revision, so listing is the only way to see it.
const FULL_LIST_INTERVAL_MS = 30 * 60_000
const DETAIL_BATCH = 50

export type SyncOutcome = {
  state: 'ok' | 'paused' | ProviderProblem
  complete: boolean
}

export async function syncRunHistory(input: {
  observations: RunObservations
  client: PipelineRunClient
  projectKey: string
  now?: () => number
}): Promise<SyncOutcome> {
  const { observations, client, projectKey } = input
  const now = input.now ?? Date.now
  let answered = false

  async function followChanges(): Promise<void> {
    for (;;) {
      const position = observations.observation(projectKey).event_cursor
      const page = await client.changes(projectKey, position)
      answered = true
      if (page.events.length > 0 && page.events.at(-1)?.cursor === position) {
        throw new ProviderUnavailable('unexpected_response')
      }
      // An empty or null page cursor means the end of the feed, not a position to resume from.
      observations.commitEvents(projectKey, page.events)
      if (page.cursor === null || page.events.length === 0) {
        return
      }
    }
  }

  async function followChangesOrRestart(): Promise<void> {
    try {
      await followChanges()
    } catch (error) {
      if (
        !(error instanceof ChangeCursorExpired) ||
        observations.observation(projectKey).event_cursor === null
      ) {
        throw error
      }
      observations.restartObservation(projectKey)
      await followChanges()
    }
  }

  async function listRuns(): Promise<void> {
    const { listed_at: listedAt } = observations.observation(projectKey)
    if (listedAt !== null && now() - listedAt >= FULL_LIST_INTERVAL_MS) {
      observations.requestFullList(projectKey)
    }
    let state = observations.observation(projectKey)
    if (!state.list_pending || state.list_cursor !== null) {
      observations.commitRuns(projectKey, (await client.list(projectKey, null)).runs)
      answered = true
    }
    while (state.list_pending) {
      const page = await client.list(projectKey, state.list_cursor)
      answered = true
      if (page.cursor !== null && page.cursor === state.list_cursor) {
        throw new ProviderUnavailable('unexpected_response')
      }
      observations.commitRuns(projectKey, page.runs, { next: page.cursor, at: now() })
      state = observations.observation(projectKey)
    }
  }

  async function loadDetails(): Promise<void> {
    for (;;) {
      const due = observations.dueDetails(projectKey, now(), DETAIL_BATCH)
      if (due.length === 0) {
        return
      }
      for (const { runId } of due) {
        try {
          observations.commitDetail(projectKey, await client.detail(projectKey, runId), now())
        } catch (error) {
          const unavailable = error instanceof RunDetailUnavailable
          // Runs after this one must get their turn even if reading it always fails.
          observations.failDetail(
            projectKey,
            runId,
            unavailable ? error.reason : 'unreadable',
            now()
          )
          if (!unavailable) {
            throw error
          }
        }
      }
    }
  }

  if (!observations.observation(projectKey).observing) {
    return { state: 'paused', complete: false }
  }
  let outcome: { state: 'ok' | ProviderProblem; complete: boolean }
  try {
    await followChangesOrRestart()
    await listRuns()
    // A run that changed while the list was being read is announced after the first pass.
    await followChangesOrRestart()
    await loadDetails()
    outcome = { state: 'ok', complete: true }
  } catch (error) {
    if (error instanceof ObservationPaused) {
      return { state: 'paused', complete: false }
    }
    if (error instanceof ProviderUnavailable) {
      outcome = { state: error.problem, complete: false }
    } else if (error instanceof ObservationDeadline) {
      outcome = { state: answered ? 'ok' : 'unreachable', complete: false }
    } else if (error instanceof ChangeCursorExpired || error instanceof RunDetailUnavailable) {
      outcome = { state: 'unexpected_response', complete: false }
    } else {
      throw error
    }
  }
  observations.recordCheck(projectKey, { ...outcome, at: now() })
  return outcome
}
