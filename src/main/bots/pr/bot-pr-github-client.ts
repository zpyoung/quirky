import { listWorkItems } from '../../github/client/list/list-work-items'
import { getPRForBranchOutcome } from '../../github/client/lookup/pr-for-branch-outcome'
import type { BotPRSweepGitHubClient } from './bot-pr-sweep-github'

/** The GitHub client calls the PR channel makes on this host: an exact PR read and a PR listing. */
export const botPRGitHubClient: BotPRSweepGitHubClient = {
  readPR: (repo, number) => getPRForBranchOutcome(repo.path, '', number, repo.connectionId ?? null),
  listPRs: (repo, query, page, limit) =>
    listWorkItems(repo.path, limit, query, page, undefined, repo.connectionId ?? null)
}
