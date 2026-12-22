import type { ConnectionPresentationModel } from './use-mobile-tasks-connection-presentation'
import {
  SHOW_MOBILE_DETAIL_METADATA_EDITORS,
  splitCommaList
} from './mobile-tasks-legacy-foundation'
import { View, Text, TextInput, colors, Pressable } from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { SuggestionChips } from './mobile-tasks-suggestion-chips'

function CommaListEditForm(props: {
  addDraft: string
  removeDraft: string
  onAddDraftChange: (draft: string) => void
  onRemoveDraftChange: (draft: string) => void
  addPlaceholder: string
  removePlaceholder: string
  saveLabel: string
  disabled: boolean
  onSave: (add: string[], remove: string[]) => void
}) {
  const add = splitCommaList(props.addDraft)
  const remove = splitCommaList(props.removeDraft)
  return (
    <>
      <TextInput
        style={styles.input}
        value={props.addDraft}
        onChangeText={props.onAddDraftChange}
        placeholder={props.addPlaceholder}
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
      />
      <TextInput
        style={[styles.input, styles.stackedInput]}
        value={props.removeDraft}
        onChangeText={props.onRemoveDraftChange}
        placeholder={props.removePlaceholder}
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
      />
      <Pressable
        style={styles.inlineSaveButton}
        disabled={props.disabled || (add.length === 0 && remove.length === 0)}
        onPress={() => props.onSave(add, remove)}
      >
        <Text style={styles.inlineSaveText}>{props.saveLabel}</Text>
      </Pressable>
    </>
  )
}

export function renderMobileTasksItemFieldEditors(model: ConnectionPresentationModel) {
  const {
    actionItem,
    detailPayload,
    itemAddAssigneesDraft,
    itemAddLabelsDraft,
    itemAssignableUsers,
    itemAssignableUsersError,
    itemAssignableUsersLoading,
    itemAvailableLabels,
    itemLabelsError,
    itemLabelsLoading,
    itemRemoveAssigneesDraft,
    itemRemoveLabelsDraft,
    itemTitleDraft,
    mutatingStatus,
    setItemAddAssigneesDraft,
    setItemAddLabelsDraft,
    setItemRemoveAssigneesDraft,
    setItemRemoveLabelsDraft,
    setItemTitleDraft,
    updateGitHubIssueMetadata,
    updateGitHubPullRequestMetadata,
    updateGitLabIssueMetadata
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_METADATA_EDITORS &&
    ((actionItem.provider === 'github' &&
      detailPayload.provider === 'github' &&
      (actionItem.source.type === 'issue' || actionItem.source.type === 'pr')) ||
      (actionItem.provider === 'gitlab' &&
        (actionItem.source.type === 'issue' || actionItem.source.type === 'mr') &&
        detailPayload.provider === 'gitlab')) ? (
    <>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>Title</Text>
        <TextInput
          style={styles.input}
          value={itemTitleDraft}
          onChangeText={setItemTitleDraft}
          placeholder="Title"
          placeholderTextColor={colors.textMuted}
        />
        <Pressable
          style={styles.inlineSaveButton}
          disabled={
            mutatingStatus ||
            itemTitleDraft.trim().length === 0 ||
            itemTitleDraft.trim() === actionItem.title
          }
          onPress={() => {
            if (actionItem.provider === 'github' && actionItem.source.type === 'pr') {
              void updateGitHubPullRequestMetadata(actionItem, {
                title: itemTitleDraft.trim()
              })
              return
            }
            if (actionItem.provider === 'github') {
              void updateGitHubIssueMetadata(actionItem, {
                title: itemTitleDraft.trim()
              })
              return
            }
            if (actionItem.provider === 'gitlab') {
              void updateGitLabIssueMetadata(actionItem, {
                title: itemTitleDraft.trim()
              })
            }
          }}
        >
          <Text style={styles.inlineSaveText}>Save title</Text>
        </Pressable>
      </View>

      <View style={styles.detailSection}>
        <View style={styles.detailSectionHeader}>
          <Text style={styles.detailSectionTitle}>Labels</Text>
          <Text style={styles.detailSectionMeta}>{detailPayload.labels.length || 'None'}</Text>
        </View>
        {actionItem.provider === 'github' ? (
          <SuggestionChips
            loading={itemLabelsLoading}
            loadingText="Loading labels..."
            error={itemLabelsError}
            empty={itemAvailableLabels.length === 0}
            emptyText="No labels in this repository."
            chips={[...new Set([...itemAvailableLabels, ...detailPayload.labels])].map((label) => {
              const selected = detailPayload.labels.includes(label)
              return {
                label,
                selected,
                disabled: mutatingStatus,
                onPress: () =>
                  void updateGitHubIssueMetadata(
                    actionItem,
                    selected ? { removeLabels: [label] } : { addLabels: [label] }
                  )
              }
            })}
          />
        ) : (
          <CommaListEditForm
            addDraft={itemAddLabelsDraft}
            removeDraft={itemRemoveLabelsDraft}
            onAddDraftChange={setItemAddLabelsDraft}
            onRemoveDraftChange={setItemRemoveLabelsDraft}
            addPlaceholder="Add labels, comma separated"
            removePlaceholder="Remove labels, comma separated"
            saveLabel="Update labels"
            disabled={mutatingStatus}
            onSave={(add, remove) =>
              void updateGitLabIssueMetadata(actionItem, { addLabels: add, removeLabels: remove })
            }
          />
        )}
      </View>

      <View style={styles.detailSection}>
        <View style={styles.detailSectionHeader}>
          <Text style={styles.detailSectionTitle}>Assignees</Text>
          <Text style={styles.detailSectionMeta}>{detailPayload.assignees.length || 'None'}</Text>
        </View>
        {actionItem.provider === 'github' ? (
          <SuggestionChips
            loading={itemAssignableUsersLoading}
            loadingText="Loading assignees..."
            error={itemAssignableUsersError}
            empty={itemAssignableUsers.length === 0}
            emptyText="No assignable users found for this repository."
            chips={[
              ...new Set([
                ...itemAssignableUsers.map((user) => user.login),
                ...detailPayload.assignees
              ])
            ].map((login) => {
              const selected = detailPayload.assignees.includes(login)
              return {
                label: login,
                selected,
                disabled: mutatingStatus,
                onPress: () =>
                  void updateGitHubIssueMetadata(
                    actionItem,
                    selected ? { removeAssignees: [login] } : { addAssignees: [login] }
                  )
              }
            })}
          />
        ) : actionItem.source.type === 'issue' ? (
          <CommaListEditForm
            addDraft={itemAddAssigneesDraft}
            removeDraft={itemRemoveAssigneesDraft}
            onAddDraftChange={setItemAddAssigneesDraft}
            onRemoveDraftChange={setItemRemoveAssigneesDraft}
            addPlaceholder="Add usernames, comma separated"
            removePlaceholder="Remove usernames, comma separated"
            saveLabel="Update assignees"
            disabled={mutatingStatus}
            onSave={(add, remove) =>
              void updateGitLabIssueMetadata(actionItem, {
                addAssignees: add,
                removeAssignees: remove
              })
            }
          />
        ) : null}
      </View>
    </>
  ) : null
}
