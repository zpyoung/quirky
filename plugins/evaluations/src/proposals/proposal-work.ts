import { decisionReason } from '../evidence/evidence-records'
import type { ProposalWork } from './proposal-work-ports'

/** Carries out what a person authorized. Without a search, no objective can be queued or launched. */
export type AuthorizedWork = ProposalWork & { readonly searchAvailable: boolean }

/**
 * Nothing here can run a search or an experiment for a proposal yet, so all of it is refused before
 * it costs anything. The search section replaces this once it can open a search.
 */
export const NO_WORK: AuthorizedWork = {
  searchAvailable: false,
  start: async ({ kind }) => ({
    status: 'not-started',
    reason: decisionReason(kind === 'search' ? 'search_unavailable' : 'experiment_unavailable'),
    isUnavailable: false
  }),
  find: async () => ({ status: 'missing' }),
  observe: async () => ({ status: 'unknown' }),
  stop: async () => {}
}
