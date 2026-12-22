import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import {
  SHOW_MOBILE_PROJECT_METADATA_EDITORS,
  projectRowType
} from './mobile-tasks-legacy-foundation'
import {
  View,
  Text,
  colors,
  Pressable,
  TextInput,
  MobileMarkdown
} from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { SuggestionChips } from './mobile-tasks-suggestion-chips'

export function renderMobileTasksProjectLabelsEditor(model: ConnectionPresentationModel) {
  const {
    mutateProjectRowMetadata,
    projectAvailableLabels,
    projectLabelsError,
    projectLabelsLoading,
    projectMutating,
    projectRowDetail,
    projectRowItem
  } = model
  if (!projectRowItem) {
    return null
  }
  const labels =
    projectRowDetail?.provider === 'github'
      ? projectRowDetail.labels
      : projectRowItem.content.labels.map((label) => label.name)
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>Labels</Text>
        <Text style={styles.detailSectionMeta}>{labels.length || 'None'}</Text>
      </View>
      <SuggestionChips
        loading={projectLabelsLoading}
        loadingText="Loading labels..."
        error={projectLabelsError}
        empty={projectAvailableLabels.length === 0}
        emptyText="No labels in this repository."
        chips={[...new Set([...projectAvailableLabels, ...labels])].map((label) => {
          const selected = labels.includes(label)
          return {
            label,
            selected,
            disabled: projectMutating,
            onPress: () =>
              void mutateProjectRowMetadata(
                projectRowItem,
                selected ? { removeLabels: [label] } : { addLabels: [label] }
              )
          }
        })}
      />
    </View>
  ) : null
}

export function renderMobileTasksProjectAssigneesEditor(model: ConnectionPresentationModel) {
  const {
    mutateProjectRowMetadata,
    projectAssignableUsers,
    projectAssignableUsersError,
    projectAssignableUsersLoading,
    projectMutating,
    projectRowDetail,
    projectRowItem
  } = model
  if (!projectRowItem) {
    return null
  }
  const assignees =
    projectRowDetail?.provider === 'github'
      ? projectRowDetail.assignees
      : projectRowItem.content.assignees.map((assignee) => assignee.login)
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>Assignees</Text>
        <Text style={styles.detailSectionMeta}>{assignees.length || 'None'}</Text>
      </View>
      <SuggestionChips
        loading={projectAssignableUsersLoading}
        loadingText="Loading assignees..."
        error={projectAssignableUsersError}
        empty={projectAssignableUsers.length === 0}
        emptyText="No assignable users found for this repository."
        chips={[
          ...new Set(
            [
              ...projectAssignableUsers,
              ...projectRowItem.content.assignees,
              ...assignees.map((login) => ({ login }))
            ].map((user) => user.login)
          )
        ].map((login) => {
          const selected = assignees.includes(login)
          return {
            label: login,
            selected,
            disabled: projectMutating,
            onPress: () =>
              void mutateProjectRowMetadata(
                projectRowItem,
                selected ? { removeAssignees: [login] } : { addAssignees: [login] }
              )
          }
        })}
      />
    </View>
  ) : null
}

export function renderMobileTasksProjectIssueMetadata(model: ConnectionPresentationModel) {
  const {
    mutateProjectRowIssueOrPr,
    projectBodyDraft,
    projectMutating,
    projectRowDetail,
    projectRowItem,
    projectTitleDraft,
    setProjectBodyDraft,
    setProjectTitleDraft
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>Title</Text>
        <TextInput
          style={styles.input}
          value={projectTitleDraft}
          onChangeText={setProjectTitleDraft}
          placeholder="Title"
          placeholderTextColor={colors.textMuted}
        />
        <Pressable
          style={styles.inlineSaveButton}
          disabled={projectMutating || projectTitleDraft.trim() === projectRowItem.content.title}
          onPress={() =>
            void mutateProjectRowIssueOrPr(projectRowItem, {
              title: projectTitleDraft.trim()
            })
          }
        >
          <Text style={styles.inlineSaveText}>Save title</Text>
        </Pressable>
      </View>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>Description</Text>
        <TextInput
          style={[styles.input, styles.bodyInput]}
          value={projectBodyDraft}
          onChangeText={setProjectBodyDraft}
          placeholder="Description"
          placeholderTextColor={colors.textMuted}
          multiline
          textAlignVertical="top"
        />
        <Pressable
          style={styles.inlineSaveButton}
          disabled={
            projectMutating ||
            projectBodyDraft ===
              (projectRowDetail?.provider === 'github'
                ? projectRowDetail.body
                : (projectRowItem.content.body ?? ''))
          }
          onPress={() =>
            void mutateProjectRowIssueOrPr(projectRowItem, {
              body: projectBodyDraft
            })
          }
        >
          <Text style={styles.inlineSaveText}>Save description</Text>
        </Pressable>
        <MobileMarkdown content={projectBodyDraft} fallback="No description." />
      </View>
    </>
  ) : (
    <>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>Title</Text>
        <Text style={styles.detailLine}>{projectRowItem.content.title}</Text>
      </View>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>Description</Text>
        <MobileMarkdown content={projectBodyDraft} fallback="No description." />
      </View>
    </>
  )
}
