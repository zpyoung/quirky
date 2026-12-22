import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import { SHOW_MOBILE_PROJECT_REVIEW_PANELS, projectRowType } from './mobile-tasks-legacy-foundation'
import { View, Text } from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import {
  GitHubChecksSection,
  GitHubPrFileCard,
  GitHubReviewersSection
} from './mobile-tasks-github-review-sections'

export function renderMobileTasksProjectReviewPanels(model: ConnectionPresentationModel) {
  const {
    addProjectGitHubFileReviewComment,
    expandedPrFilePath,
    prFileCommentDrafts,
    prFileContents,
    prFileLoadingPath,
    projectAssignableUsersError,
    projectAssignableUsersLoading,
    projectMutating,
    projectReviewerCandidates,
    projectReviewersDraft,
    projectRowDetail,
    projectRowHostedRepo,
    projectRowItem,
    projectSelectedReviewerLogins,
    refreshProjectGitHubChecks,
    requestProjectGitHubReviewers,
    rerunProjectGitHubChecks,
    setPrFileCommentDrafts,
    setProjectReviewersDraft,
    toggleProjectGitHubFileExpansion,
    toggleProjectGitHubFileViewed
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_REVIEW_PANELS &&
    projectRowItem.itemType === 'PULL_REQUEST' &&
    projectRowDetail?.provider === 'github' &&
    projectRowHostedRepo ? (
    <>
      <GitHubReviewersSection
        detail={projectRowDetail}
        loading={projectAssignableUsersLoading}
        error={projectAssignableUsersError}
        candidates={projectReviewerCandidates}
        selectedLogins={projectSelectedReviewerLogins}
        draft={projectReviewersDraft}
        onDraftChange={setProjectReviewersDraft}
        disabled={projectMutating}
        onRequest={(logins) => void requestProjectGitHubReviewers(projectRowItem, logins)}
      />

      {projectRowType(projectRowItem) === 'pr' ? (
        <GitHubChecksSection
          checks={projectRowDetail.checks}
          disabled={projectMutating}
          onRefresh={() => void refreshProjectGitHubChecks(projectRowItem)}
          onRerun={(failedOnly) => void rerunProjectGitHubChecks(projectRowItem, failedOnly)}
        />
      ) : null}

      {projectRowDetail.files.length > 0 ? (
        <View style={styles.detailSection}>
          <Text style={styles.detailSectionTitle}>Changed files</Text>
          {projectRowDetail.files.map((file) => (
            <GitHubPrFileCard
              key={file.path}
              file={file}
              disabled={projectMutating}
              pullRequestId={projectRowDetail.pullRequestId}
              expandedPath={expandedPrFilePath}
              loadingPath={prFileLoadingPath}
              contents={prFileContents}
              commentDrafts={prFileCommentDrafts}
              setCommentDrafts={setPrFileCommentDrafts}
              onToggleExpansion={() => void toggleProjectGitHubFileExpansion(projectRowItem, file)}
              onToggleViewed={() => void toggleProjectGitHubFileViewed(projectRowItem, file)}
              onSubmitComment={(line) =>
                void addProjectGitHubFileReviewComment(projectRowItem, file, line)
              }
            />
          ))}
        </View>
      ) : null}
    </>
  ) : null
}
