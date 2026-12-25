import type { WorkerSection } from '../section-commands'
import { deleteAnalyses } from './analysis-deletion'
import { changeImprovements, readImprovements } from './proposal-panel-commands'
import { proposalSteps } from './proposal-steps'
import { runProposalTools } from './proposal-tools'
import type { AuthorizedWork } from './proposal-work'

/** `work` carries out what a person authorized, and nothing else here can start anything. */
export const improvementSection = (work: AuthorizedWork): WorkerSection => ({
  commands: {
    'proposals.read': readImprovements(work),
    'proposals.act': changeImprovements(work),
    'proposals.tools': runProposalTools
  },
  step: proposalSteps(work),
  deleteMadeFromRuns: deleteAnalyses
})
