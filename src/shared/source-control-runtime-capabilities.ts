import { GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY } from './github/draft-images'

export const GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY = 'github.markPRReadyForReview' as const
export const GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE =
  'Marking a pull request ready requires a newer Quirky server. Update the server and try again.'
export const GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY =
  'gitlab.updateMR.readyForReview.v1' as const
export const GITLAB_READY_FOR_REVIEW_UPDATE_REQUIRED_MESSAGE =
  'Marking a merge request ready requires a newer Quirky server. Update the server and try again.'
// Older servers drop `involvement` from gitlab.listMRs and would list everyone's MRs.
export const GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY = 'gitlab.listMRs.involvement.v1' as const
export const GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE =
  'Filtering merge requests by you requires a newer Quirky server. Update the server and try again.'
// Commit-message generation: the host plans Antigravity with the model the user configured.
export const ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY =
  'git.antigravity-configured-model.v1' as const

export const GIT_BLAME_CAPABILITY = 'git.blame.v1' as const
export const LEGACY_GIT_DIFF_RUNTIME_CAPABILITY = 'git.diff.legacyEncoding.v1' as const

// The host honors `expectedHeadSha` on GitHub PR and GitLab MR merges; older hosts drop it and merge unfenced.
export const MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY = 'github.mergePR.expectedHead.v1' as const
export const MOBILE_PAUSED_GIT_RUNTIME_CAPABILITY = 'mobile.git.pausedOperation.v1' as const
export const GITHUB_PR_DRAFT_RUNTIME_CAPABILITY = 'mobile.github.prDraft.v1' as const
export const MOBILE_FOLDER_SCM_RUNTIME_CAPABILITY = 'mobile.git.folderScm.v1' as const
export const MOBILE_GRAPH_RUNTIME_CAPABILITY = 'mobile.git.graph.v1' as const
export const FIRST_WORK_BRANCH_NAME_RUNTIME_CAPABILITY = 'worktree.firstWorkBranchName.v1' as const
export const EXACT_HOSTED_REVIEW_BASE_RUNTIME_CAPABILITY = 'hostedReview.exactBase.v1' as const
export const EXACT_HOSTED_REVIEW_BASE_UPDATE_REQUIRED_MESSAGE =
  'This base branch requires a newer Quirky server. Update the server and try again.'

// The host serves `git.reviewBehavior` and `git.reviewSource`. A phone may call only the first.
export const REVIEW_BEHAVIOR_RUNTIME_CAPABILITY = 'git.review-behavior.v1' as const

export const SOURCE_CONTROL_RUNTIME_CAPABILITIES = [
  GIT_BLAME_CAPABILITY,
  LEGACY_GIT_DIFF_RUNTIME_CAPABILITY,
  GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY,
  GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY,
  MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY,
  MOBILE_PAUSED_GIT_RUNTIME_CAPABILITY,
  GITHUB_PR_DRAFT_RUNTIME_CAPABILITY,
  MOBILE_FOLDER_SCM_RUNTIME_CAPABILITY,
  EXACT_HOSTED_REVIEW_BASE_RUNTIME_CAPABILITY,
  FIRST_WORK_BRANCH_NAME_RUNTIME_CAPABILITY,
  MOBILE_GRAPH_RUNTIME_CAPABILITY,
  REVIEW_BEHAVIOR_RUNTIME_CAPABILITY
] as const
