import { WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES } from './workspace-attachment-capabilities'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from './sidebar-inputs-switch'

export const PROJECT_HOST_SETUP_RUNTIME_CAPABILITY = 'project-host-setup.v1' as const
// Why: older hosts strip `hostId` from setup update/delete and act on the first same-id twin.
export const PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY =
  'project-host-setup.host-target.v1' as const
export const WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY = 'workspace-run-context.v1' as const
export const WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY = 'worktree.provisioned-root.v1' as const
export const WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY =
  'worktree.linked-work-item-context.v1' as const
export const WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY =
  'worktree.github-pr-suppression.v1' as const
// Legacy clients cannot safely derive a branch name from a qualified ref selector.
export const REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY =
  'repo.search-qualified-refs.v1' as const
export const FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY =
  'folder-workspace.path-status.v1' as const
// Why: older hosts strip worktree.create's clientMutationId, so mobile must only
// replay ambiguous cutovers when the host advertises idempotent create support;
// status.worktreeCreateIdempotency carries the optional host retention policy.
export const WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY =
  'worktree.create-idempotency.v1' as const
export const WORKTREE_BRANCH_INTENT_RUNTIME_CAPABILITY = 'worktree.branch-intent.v1' as const
// Scope of the claim: a hook that RUNS and fails cannot delete the checkout. It does not promise
// the hook was found — an SSH host whose quirky.yaml cannot be read answers "no hook" and the removal
// proceeds, because a failed read is indistinguishable from an absent file across the relay
// (#20196 tracks the provider contract that would separate them).
// Why (#19334): "accepts --run-hooks" and "refuses to delete when the archive hook fails" were
// indistinguishable from the outside — both take the flag and behave identically on success, so
// the only way to tell an unfixed host apart was to fail a hook and see whether the checkout
// survived. Lifecycle integrations keep teardown evidence inside the checkout and cannot risk
// that. Advertised unconditionally: every build carrying this constant has the gate.
export const WORKTREE_ARCHIVE_FAILURE_BLOCKING_RUNTIME_CAPABILITY =
  'worktree.archive-failure-blocking.v1' as const
export const WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY =
  'worktree.visibility-defaults.v1' as const
export const WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY =
  'worktree.visibility-source-defaults.v1' as const
// Why: Git's checkout delete outlives worktree.rm's older client timeouts. A client with this waits
// for the reply and shows `removing` rows as Deleting; one without it is answered on acceptance and
// would re-show that row as a normal workspace, so the host leaves such rows out of its listings.
export const WORKTREE_BACKGROUND_REMOVAL_RUNTIME_CAPABILITY =
  'worktree.background-removal.v1' as const

// Why: older hosts strip `tags`/`addTags`/`removeTags` and reject `worktreeTag.*`, so clients show
// tag controls only on hosts that advertise this.
export const WORKTREE_TAGS_RUNTIME_CAPABILITY = 'worktree-tags.v1' as const
// Why: older hosts strip `addTags`/`removeTags` from repo.update and projectGroup.update and still
// report success, so clients offer project and group tags only on hosts that advertise this.
export const PROJECT_TAGS_RUNTIME_CAPABILITY = 'project-tags.v1' as const
// Why: older hosts refuse worktreeTag.create and worktreeTag.update from a phone, so it hides tag colors.
export const MOBILE_TAG_COLORS_RUNTIME_CAPABILITY = 'worktree-tags.mobile-colors.v1' as const
export const WORKTREE_STATUS_REVIEW_OVERRIDE_RUNTIME_CAPABILITY =
  'worktree.status-review-override.v1' as const
// Why: older hosts reject a saved view's `activityFilters` key, so clients drop it for them.
export const WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY =
  'workspace-view-activity-filters.v1' as const
// Why: older hosts store the archived flag but never put the worktree to sleep.
export const WORKTREE_ARCHIVE_SLEEPS_RUNTIME_CAPABILITY = 'worktree-archive-sleeps.v1' as const
export const WORKTREE_PORT_BLOCKS_RUNTIME_CAPABILITY = 'worktree-port-blocks.v1' as const
// Why: rows from older hosts carry no `unreadSource`, so a reader cannot tell a bell from agent news.
export const WORKSPACE_UNREAD_SOURCE_RUNTIME_CAPABILITY = 'workspace-unread-source.v1' as const
// Why: older hosts' strict ui.set rejects the whole call over `notificationsMutedByWorktree`.
export const UI_NOTIFICATIONS_MUTE_RUNTIME_CAPABILITY = 'ui.notifications-mute.v1' as const
// Why: older hosts' strict ui.set rejects the whole call over `workspaceViewSections`.
export const WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY = 'workspace-view-sections.v1' as const
export const MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY =
  'workspace.mobile-lifecycle.v1' as const
export const WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY =
  'worktree.rows-changed-event.v1' as const

// Hosts that run an existing worktree's setup once the user approves that worktree's content.
export const WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY =
  'worktree.run-approved-setup.v1' as const
// settings.get reports and settings.update accepts the host-owned settings (host-owned-settings.ts),
// and the host applies its own copies of the create settings to every workspace it creates.
export const HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY = 'settings.host-owned.v1' as const

export const WORKTREE_RUNTIME_CAPABILITIES = [
  HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY,
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY,
  WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
  ...WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_BRANCH_INTENT_RUNTIME_CAPABILITY,
  WORKTREE_ARCHIVE_FAILURE_BLOCKING_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY,
  PROJECT_TAGS_RUNTIME_CAPABILITY,
  MOBILE_TAG_COLORS_RUNTIME_CAPABILITY,
  WORKTREE_STATUS_REVIEW_OVERRIDE_RUNTIME_CAPABILITY,
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKTREE_ARCHIVE_SLEEPS_RUNTIME_CAPABILITY,
  WORKTREE_PORT_BLOCKS_RUNTIME_CAPABILITY,
  WORKSPACE_UNREAD_SOURCE_RUNTIME_CAPABILITY,
  WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY,
  UI_NOTIFICATIONS_MUTE_RUNTIME_CAPABILITY,
  WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY,
  MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY,
  ...(QUIRKY_SIDEBAR_INPUTS_IS_MAIN ? [] : [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY])
] as const
