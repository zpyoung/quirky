import type { WorkerSection } from '../section-commands'
import { deleteAnalyses } from './analysis-deletion'
import { changeImprovements, readImprovements } from './proposal-panel-commands'
import { proposalSteps } from './proposal-steps'
import { runProposalTools } from './proposal-tools'
import { authorizedWork } from './proposal-work'

/** `workFor` carries out what a person authorized, and nothing else here can start anything. */
export const improvementSection = (workFor = authorizedWork): WorkerSection => ({
  commands: {
    'proposals.read': readImprovements,
    'proposals.act': changeImprovements(workFor),
    'proposals.tools': runProposalTools
  },
  step: proposalSteps(workFor),
  deleteMadeFromRuns: deleteAnalyses
})
