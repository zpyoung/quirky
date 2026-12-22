import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import {
  getGitHubReviewSummary,
  getGitHubReviewerRows,
  splitReviewerList,
  isFailedGitHubCheck,
  GitHubPrFileDiff,
  type GitHubDetailFile
} from './mobile-tasks-legacy-foundation'
import {
  View,
  Text,
  ActivityIndicator,
  colors,
  Pressable,
  TextInput,
  Linking,
  ExternalLink
} from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { SuggestionChips } from './mobile-tasks-suggestion-chips'

type ReviewDetail = Parameters<typeof getGitHubReviewSummary>[0] &
  Parameters<typeof getGitHubReviewerRows>[0]

/** Requested reviewers plus the picker that requests more, for the item and project row drawers. */
export function GitHubReviewersSection(props: {
  detail: ReviewDetail | null
  loading: boolean
  error: string | null | undefined
  candidates: ConnectionPresentationModel['itemReviewerCandidates']
  selectedLogins: ReadonlySet<string>
  draft: string
  onDraftChange: (draft: string) => void
  disabled: boolean
  onRequest: (logins?: string[]) => void
}) {
  const { detail, candidates, disabled } = props
  return (
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>Reviewers</Text>
        {detail ? (
          <Text style={styles.detailSectionMeta}>{getGitHubReviewSummary(detail)}</Text>
        ) : null}
      </View>
      {detail ? (
        getGitHubReviewerRows(detail).length === 0 ? (
          <Text style={styles.detailMuted}>No reviewers requested.</Text>
        ) : (
          getGitHubReviewerRows(detail).map((reviewer) => (
            <View key={reviewer.login} style={styles.reviewerRow}>
              <View style={styles.reviewerAvatar}>
                <Text style={styles.reviewerAvatarText}>
                  {reviewer.login.slice(0, 1).toUpperCase()}
                </Text>
              </View>
              <View style={styles.reviewerInfo}>
                <Text style={styles.reviewerName} numberOfLines={1}>
                  {reviewer.login}
                </Text>
                {reviewer.name ? (
                  <Text style={styles.reviewerMeta} numberOfLines={1}>
                    {reviewer.name}
                  </Text>
                ) : null}
              </View>
              <Text style={styles.reviewerState}>{reviewer.stateLabel}</Text>
            </View>
          ))
        )
      ) : null}
      <SuggestionChips
        loading={props.loading}
        loadingText="Loading reviewers..."
        error={props.error}
        empty={candidates.length === 0}
        emptyText="No reviewer suggestions found."
        chips={candidates.map((user) => {
          const selected = props.selectedLogins.has(user.login.trim().toLowerCase())
          return {
            label: user.login,
            selected,
            disabled: disabled || selected,
            onPress: () => props.onRequest([user.login])
          }
        })}
      />
      <TextInput
        style={styles.input}
        value={props.draft}
        onChangeText={props.onDraftChange}
        placeholder="Request reviewers"
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
      />
      <Pressable
        style={styles.inlineSaveButton}
        disabled={disabled || splitReviewerList(props.draft).length === 0}
        onPress={() => props.onRequest()}
      >
        <Text style={styles.inlineSaveText}>Request review</Text>
      </Pressable>
    </View>
  )
}

export function GitHubChecksSection(props: {
  checks: Extract<
    NonNullable<ConnectionPresentationModel['detailPayload']>,
    { provider: 'github' }
  >['checks']
  disabled: boolean
  onRefresh: () => void
  onRerun: (failedOnly: boolean) => void
}) {
  const { checks, disabled } = props
  return (
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>Checks</Text>
        <View style={styles.inlineActionRow}>
          <Pressable
            style={styles.inlineSaveButtonCompact}
            disabled={disabled}
            onPress={props.onRefresh}
          >
            <Text style={styles.inlineSaveText}>Refresh</Text>
          </Pressable>
          <Pressable
            style={styles.inlineSaveButtonCompact}
            disabled={disabled || !checks.some(isFailedGitHubCheck)}
            onPress={() => props.onRerun(true)}
          >
            <Text style={styles.inlineSaveText}>Rerun failed</Text>
          </Pressable>
          <Pressable
            style={styles.inlineSaveButtonCompact}
            disabled={disabled || checks.length === 0}
            onPress={() => props.onRerun(false)}
          >
            <Text style={styles.inlineSaveText}>Rerun all</Text>
          </Pressable>
        </View>
      </View>
      {checks.length === 0 ? (
        <Text style={styles.detailMuted}>No checks found.</Text>
      ) : (
        checks.map((check) => (
          <Pressable
            key={`${check.name}:${check.status}:${check.url ?? ''}`}
            style={styles.fileActionRow}
            disabled={!check.url}
            onPress={() => {
              if (check.url) {
                void Linking.openURL(check.url)
              }
            }}
          >
            <Text style={styles.detailLine} numberOfLines={2}>
              {check.name} · {check.conclusion ?? check.status}
            </Text>
            {check.url ? <ExternalLink size={14} color={colors.textSecondary} /> : null}
          </Pressable>
        ))
      )}
    </View>
  )
}

export function gitHubFileSummary(file: GitHubDetailFile) {
  return (
    <>
      {file.path}
      {typeof file.additions === 'number' || typeof file.deletions === 'number'
        ? ` · +${file.additions ?? 0} -${file.deletions ?? 0}`
        : ''}
    </>
  )
}

/** One changed file of a pull request: expandable diff, viewed toggle and line comments. */
export function GitHubPrFileCard(props: {
  file: GitHubDetailFile
  disabled: boolean
  pullRequestId: string | null | undefined
  expandedPath: ConnectionPresentationModel['expandedPrFilePath']
  loadingPath: ConnectionPresentationModel['prFileLoadingPath']
  contents: ConnectionPresentationModel['prFileContents']
  commentDrafts: ConnectionPresentationModel['prFileCommentDrafts']
  setCommentDrafts: ConnectionPresentationModel['setPrFileCommentDrafts']
  onToggleExpansion: () => void
  onToggleViewed: () => void
  onSubmitComment: (line: number) => void
}) {
  const { file, disabled, contents } = props
  return (
    <View style={styles.fileCard}>
      <Pressable style={styles.fileActionRow} disabled={disabled} onPress={props.onToggleExpansion}>
        <Text style={styles.detailLine}>{gitHubFileSummary(file)}</Text>
        <Text style={styles.detailSectionMeta}>
          {props.expandedPath === file.path ? 'Hide' : 'View'}
        </Text>
      </Pressable>
      <Pressable
        style={styles.inlineSaveButtonCompact}
        disabled={disabled || !props.pullRequestId}
        onPress={props.onToggleViewed}
      >
        <Text style={styles.inlineSaveText}>
          {file.viewerViewedState === 'VIEWED' ? 'Mark unviewed' : 'Mark viewed'}
        </Text>
      </Pressable>
      {props.expandedPath === file.path ? (
        <View style={styles.filePreview}>
          {props.loadingPath === file.path ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : contents[file.path]?.originalIsBinary || contents[file.path]?.modifiedIsBinary ? (
            <Text style={styles.detailMuted}>Binary file.</Text>
          ) : contents[file.path] ? (
            <GitHubPrFileDiff
              filePath={file.path}
              contents={contents[file.path]}
              commentDrafts={props.commentDrafts}
              disabled={disabled}
              onCommentDraftChange={(draftKey, next) =>
                props.setCommentDrafts((current) => ({ ...current, [draftKey]: next }))
              }
              onSubmitComment={props.onSubmitComment}
            />
          ) : (
            <Text style={styles.detailMuted}>File contents unavailable.</Text>
          )}
        </View>
      ) : null}
    </View>
  )
}
