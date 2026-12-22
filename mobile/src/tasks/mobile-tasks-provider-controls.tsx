import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import {
  ScrollView,
  TaskProviderLogo,
  colors,
  Text,
  View,
  GitBranch
} from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { TaskSegmentButton } from './mobile-tasks-segment-button'
import { getRepoBadgeColor } from './mobile-tasks-legacy-foundation'
import { renderMobileTasksGitHubViewControls } from './mobile-tasks-github-view-controls'
import { renderMobileTasksLinearViewControls } from './mobile-tasks-linear-view-controls'
import { renderMobileTasksJiraViewControls } from './mobile-tasks-jira-view-controls'

export function renderMobileTasksProviderControls(model: ConnectionPresentationModel) {
  const {
    githubMode,
    gitlabFilterLabel,
    gitlabView,
    provider,
    providerLabel,
    repoPickerLabel,
    repoPickerSelectedRepo,
    setShowGitLabFilterPicker,
    setShowGitLabViewPicker,
    setShowProviderPicker,
    setShowRepoPicker,
    setShowSortPicker,
    sortLabel,
    taskUiReady
  } = model
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.toolbarScroll}
      contentContainerStyle={styles.toolbar}
    >
      <TaskSegmentButton ready={taskUiReady} onPress={() => setShowProviderPicker(true)}>
        <TaskProviderLogo provider={provider} size={14} color={colors.textPrimary} />
        <Text style={styles.segmentButtonText}>{providerLabel}</Text>
      </TaskSegmentButton>

      {provider === 'gitlab' || (provider === 'github' && githubMode !== 'project') ? (
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowRepoPicker(true)}>
          {repoPickerSelectedRepo ? (
            <View
              style={[
                styles.segmentRepoDot,
                {
                  backgroundColor: getRepoBadgeColor(repoPickerSelectedRepo)
                }
              ]}
            />
          ) : null}
          <Text style={styles.segmentSecondaryText}>{repoPickerLabel}</Text>
        </TaskSegmentButton>
      ) : null}

      {renderMobileTasksGitHubViewControls(model)}

      {provider === 'gitlab' && (
        <>
          <TaskSegmentButton ready={taskUiReady} onPress={() => setShowGitLabViewPicker(true)}>
            <Text style={styles.segmentSecondaryText}>
              {gitlabView === 'project' ? 'Project MRs' : 'My Todos'}
            </Text>
          </TaskSegmentButton>
          {gitlabView === 'project' && (
            <TaskSegmentButton ready={taskUiReady} onPress={() => setShowGitLabFilterPicker(true)}>
              <Text style={styles.segmentSecondaryText}>{gitlabFilterLabel}</Text>
            </TaskSegmentButton>
          )}
        </>
      )}

      {renderMobileTasksLinearViewControls(model)}

      {renderMobileTasksJiraViewControls(model)}

      {provider !== 'linear' && !(provider === 'github' && githubMode === 'project') ? (
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowSortPicker(true)}>
          <GitBranch size={14} color={colors.textSecondary} />
          <Text style={styles.segmentSecondaryText}>Sort: {sortLabel}</Text>
        </TaskSegmentButton>
      ) : null}
    </ScrollView>
  )
}
