import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import { Text, View, Linking, ExternalLink, colors } from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { TaskSegmentButton } from './mobile-tasks-segment-button'

export function renderMobileTasksGitHubViewControls(model: ConnectionPresentationModel) {
  const {
    activeGitHubProjectView,
    activeProjectLabel,
    githubIssueSourceLabel,
    githubIssueSourceRows,
    githubMode,
    githubModeLabel,
    githubPresetLabel,
    githubProjectAvailableSummaryFields,
    githubProjectFieldsLabel,
    githubProjectSortLabel,
    githubProjectTable,
    provider,
    selectedGitHubProjectViewUrl,
    setShowGitHubIssueSourcePicker,
    setShowGitHubKindPicker,
    setShowGitHubPresetPicker,
    setShowGitHubProjectFieldsPicker,
    setShowGitHubProjectPicker,
    setShowGitHubProjectSortPicker,
    setShowGitHubProjectViewPicker,
    taskUiReady,
    visibleGitHubProjectRows
  } = model
  return (
    provider === 'github' && (
      <>
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowGitHubKindPicker(true)}>
          <Text style={styles.segmentSecondaryText}>{githubModeLabel}</Text>
        </TaskSegmentButton>
        {githubMode === 'items' ? (
          <>
            <TaskSegmentButton ready={taskUiReady} onPress={() => setShowGitHubPresetPicker(true)}>
              <Text style={styles.segmentSecondaryText}>{githubPresetLabel}</Text>
            </TaskSegmentButton>
            {githubIssueSourceRows.length > 0 ? (
              <TaskSegmentButton
                ready={taskUiReady}
                onPress={() => setShowGitHubIssueSourcePicker(true)}
              >
                <Text style={styles.segmentSecondaryText}>Source: {githubIssueSourceLabel}</Text>
              </TaskSegmentButton>
            ) : null}
          </>
        ) : (
          <>
            <TaskSegmentButton ready={taskUiReady} onPress={() => setShowGitHubProjectPicker(true)}>
              <Text style={styles.segmentSecondaryText}>{activeProjectLabel}</Text>
            </TaskSegmentButton>
            {activeGitHubProjectView ? (
              <TaskSegmentButton
                ready={taskUiReady}
                onPress={() => setShowGitHubProjectViewPicker(true)}
              >
                <Text style={styles.segmentSecondaryText}>{activeGitHubProjectView.name}</Text>
              </TaskSegmentButton>
            ) : null}
            {githubProjectTable ? (
              <TaskSegmentButton
                ready={taskUiReady}
                onPress={() => setShowGitHubProjectSortPicker(true)}
              >
                <Text style={styles.segmentSecondaryText}>Sort: {githubProjectSortLabel}</Text>
              </TaskSegmentButton>
            ) : null}
            {githubProjectAvailableSummaryFields.length > 0 ? (
              <TaskSegmentButton
                ready={taskUiReady}
                onPress={() => setShowGitHubProjectFieldsPicker(true)}
              >
                <Text style={styles.segmentSecondaryText}>Fields: {githubProjectFieldsLabel}</Text>
              </TaskSegmentButton>
            ) : null}
            {githubProjectTable ? (
              <View style={styles.segmentCountPill}>
                <Text style={styles.segmentSecondaryText}>{visibleGitHubProjectRows.length}</Text>
              </View>
            ) : null}
            {selectedGitHubProjectViewUrl ? (
              <TaskSegmentButton
                ready={taskUiReady}
                onPress={() => void Linking.openURL(selectedGitHubProjectViewUrl)}
                iconOnly
                accessibilityLabel="Open view in GitHub"
              >
                <ExternalLink size={14} color={colors.textSecondary} />
              </TaskSegmentButton>
            ) : null}
          </>
        )}
      </>
    )
  )
}
