import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import { Text } from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { TaskSegmentButton } from './mobile-tasks-segment-button'

export function renderMobileTasksLinearViewControls(model: ConnectionPresentationModel) {
  const {
    linearConnected,
    linearFilterLabel,
    linearGroupLabel,
    linearOrderLabel,
    linearTeamLabel,
    linearViewLabel,
    linearWorkspaceLabel,
    linearWorkspaces,
    provider,
    setShowLinearDisplayPicker,
    setShowLinearFilterPicker,
    setShowLinearGroupPicker,
    setShowLinearOrderPicker,
    setShowLinearTeamPicker,
    setShowLinearViewPicker,
    setShowLinearWorkspacePicker,
    taskUiReady
  } = model
  return (
    provider === 'linear' &&
    linearConnected && (
      <>
        {linearWorkspaces.length > 1 ? (
          <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearWorkspacePicker(true)}>
            <Text style={styles.segmentSecondaryText}>{linearWorkspaceLabel}</Text>
          </TaskSegmentButton>
        ) : null}
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearTeamPicker(true)}>
          <Text style={styles.segmentSecondaryText}>{linearTeamLabel}</Text>
        </TaskSegmentButton>
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearFilterPicker(true)}>
          <Text style={styles.segmentSecondaryText}>{linearFilterLabel}</Text>
        </TaskSegmentButton>
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearViewPicker(true)}>
          <Text style={styles.segmentSecondaryText}>{linearViewLabel}</Text>
        </TaskSegmentButton>
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearGroupPicker(true)}>
          <Text style={styles.segmentSecondaryText}>Group: {linearGroupLabel}</Text>
        </TaskSegmentButton>
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearOrderPicker(true)}>
          <Text style={styles.segmentSecondaryText}>Order: {linearOrderLabel}</Text>
        </TaskSegmentButton>
        <TaskSegmentButton ready={taskUiReady} onPress={() => setShowLinearDisplayPicker(true)}>
          <Text style={styles.segmentSecondaryText}>Display</Text>
        </TaskSegmentButton>
      </>
    )
  )
}
