import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import {
  SHOW_MOBILE_DETAIL_METADATA_EDITORS,
  SHOW_MOBILE_DETAIL_REVIEW_PANELS
} from './mobile-tasks-legacy-foundation'
import {
  TextInput,
  colors,
  Pressable,
  Text,
  MobileMarkdown,
  View
} from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import {
  GitHubPrFileCard,
  GitHubReviewersSection,
  gitHubFileSummary
} from './mobile-tasks-github-review-sections'
import { detailPayloadBody } from './mobile-tasks-provider-detail-types'

export function renderMobileTasksItemBodyEditor(model: ConnectionPresentationModel) {
  const {
    actionItem,
    detailPayload,
    itemBodyDraft,
    mutatingStatus,
    setItemBodyDraft,
    updateGitHubIssueMetadata,
    updateGitHubPullRequestMetadata,
    updateGitLabIssueMetadata
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  const attachmentImageUrls =
    detailPayload.provider === 'github' ? detailPayload.attachmentImageUrls : undefined
  return SHOW_MOBILE_DETAIL_METADATA_EDITORS &&
    ((actionItem.provider === 'github' &&
      detailPayload.provider === 'github' &&
      (actionItem.source.type === 'issue' || actionItem.source.type === 'pr')) ||
      (actionItem.provider === 'gitlab' &&
        detailPayload.provider === 'gitlab' &&
        (actionItem.source.type === 'issue' || actionItem.source.type === 'mr'))) ? (
    <>
      <TextInput
        style={[styles.input, styles.bodyInput]}
        value={itemBodyDraft}
        onChangeText={setItemBodyDraft}
        placeholder="Description"
        placeholderTextColor={colors.textMuted}
        multiline
        textAlignVertical="top"
      />
      <Pressable
        style={styles.inlineSaveButton}
        disabled={mutatingStatus || itemBodyDraft === detailPayload.body}
        onPress={() => {
          if (actionItem.provider === 'github' && actionItem.source.type === 'pr') {
            void updateGitHubPullRequestMetadata(actionItem, {
              body: itemBodyDraft
            })
            return
          }
          if (actionItem.provider === 'github' && actionItem.source.type === 'issue') {
            void updateGitHubIssueMetadata(actionItem, {
              body: itemBodyDraft
            })
            return
          }
          if (
            actionItem.provider === 'gitlab' &&
            (actionItem.source.type === 'issue' || actionItem.source.type === 'mr')
          ) {
            void updateGitLabIssueMetadata(actionItem, {
              body: itemBodyDraft
            })
          }
        }}
      >
        <Text style={styles.inlineSaveText}>Save description</Text>
      </Pressable>
      <MobileMarkdown
        content={itemBodyDraft}
        fallback="No description."
        attachmentImageUrls={attachmentImageUrls}
      />
    </>
  ) : (
    <MobileMarkdown
      content={detailPayloadBody(detailPayload)}
      fallback="No description."
      attachmentImageUrls={attachmentImageUrls}
    />
  )
}

export function renderMobileTasksItemReviewPanel(model: ConnectionPresentationModel) {
  const {
    actionItem,
    detailPayload,
    itemAssignableUsersError,
    itemAssignableUsersLoading,
    itemReviewerCandidates,
    itemReviewersDraft,
    itemSelectedReviewerLogins,
    mutatingStatus,
    requestGitHubReviewers,
    setItemReviewersDraft
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_REVIEW_PANELS &&
    actionItem.provider === 'github' &&
    actionItem.source.type === 'pr' ? (
    <GitHubReviewersSection
      detail={detailPayload.provider === 'github' ? detailPayload : null}
      loading={itemAssignableUsersLoading}
      error={itemAssignableUsersError}
      candidates={itemReviewerCandidates}
      selectedLogins={itemSelectedReviewerLogins}
      draft={itemReviewersDraft}
      onDraftChange={setItemReviewersDraft}
      disabled={mutatingStatus}
      onRequest={(logins) => void requestGitHubReviewers(actionItem, logins)}
    />
  ) : null
}

export function renderMobileTasksItemFiles(model: ConnectionPresentationModel) {
  const {
    actionItem,
    addGitHubFileReviewComment,
    detailPayload,
    expandedPrFilePath,
    mutatingStatus,
    prFileCommentDrafts,
    prFileContents,
    prFileLoadingPath,
    setPrFileCommentDrafts,
    toggleGitHubFileExpansion,
    toggleGitHubFileViewed
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_REVIEW_PANELS &&
    detailPayload.provider === 'github' &&
    detailPayload.files.length > 0 ? (
    <View style={styles.detailSection}>
      <Text style={styles.detailSectionTitle}>Changed files</Text>
      {detailPayload.files.map((file) =>
        actionItem.provider === 'github' && actionItem.source.type === 'pr' ? (
          <GitHubPrFileCard
            key={file.path}
            file={file}
            disabled={mutatingStatus}
            pullRequestId={detailPayload.pullRequestId}
            expandedPath={expandedPrFilePath}
            loadingPath={prFileLoadingPath}
            contents={prFileContents}
            commentDrafts={prFileCommentDrafts}
            setCommentDrafts={setPrFileCommentDrafts}
            onToggleExpansion={() => void toggleGitHubFileExpansion(actionItem, file)}
            onToggleViewed={() => void toggleGitHubFileViewed(actionItem, file)}
            onSubmitComment={(line) => void addGitHubFileReviewComment(actionItem, file, line)}
          />
        ) : (
          <Text key={file.path} style={styles.detailLine}>
            {gitHubFileSummary(file)}
          </Text>
        )
      )}
    </View>
  ) : null
}
