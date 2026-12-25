import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID
} from '../../../src/shared/workspace-view/workspace-view-ui'
import {
  ALL_VIEW_LABEL,
  NEEDS_YOU_VIEW_LABEL,
  REVERT_VIEW_LABEL,
  SAVE_AS_NEW_VIEW_LABEL,
  WORKSPACE_VIEWS_LABEL
} from '../worktree/workspace-options-copy'
import { hostScreenStyles as styles } from './host-screen-styles'
import type { HostScreenController } from './use-host-screen-controller'
import { CheckRow, DrillRow, OptionRowList } from './workspace-option-rows'
import { activeSavedView, hasUnsavedViewEdits } from '../worktree/workspace-view-settings'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** The desktop's views to switch between and save to; which one shows stays this phone's choice. */
export function WorkspaceViewsSection({
  controller,
  onSaveAsNew
}: {
  controller: HostScreenController
  onSaveAsNew: () => void
}) {
  useMobileColorScheme()
  const { settings, state, needsYouCount } = controller
  const { activeViewId, hiddenBuiltinViews, savedViews } = state.view
  const orderedViews = [...savedViews].sort((a, b) => Number(b.starred) - Number(a.starred))
  const showsNeedsYou = !hiddenBuiltinViews.includes(BUILTIN_NEEDS_YOU_VIEW_ID)
  const canSave = settings.canSaveViews && activeViewId !== BUILTIN_NEEDS_YOU_VIEW_ID
  if (!showsNeedsYou && orderedViews.length === 0 && !canSave) {
    return null
  }
  // Switching resets a view to what is saved, so a tap on the open one must not drop its edits.
  const switchTo = (viewId: string) => {
    if (viewId !== activeViewId) {
      settings.switchView(viewId)
    }
  }
  return (
    <View testID="workspace-option-section-views">
      <Text style={styles.filterSectionLabel}>{WORKSPACE_VIEWS_LABEL}</Text>
      <View style={styles.filterGroup}>
        <OptionRowList>
          {[
            <CheckRow
              key={ALL_WORKSPACE_VIEW_ID}
              radio
              label={ALL_VIEW_LABEL}
              checked={activeViewId === ALL_WORKSPACE_VIEW_ID}
              onPress={() => switchTo(ALL_WORKSPACE_VIEW_ID)}
            />,
            ...(showsNeedsYou
              ? [
                  <CheckRow
                    key={BUILTIN_NEEDS_YOU_VIEW_ID}
                    radio
                    label={NEEDS_YOU_VIEW_LABEL}
                    detail={String(needsYouCount)}
                    checked={activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID}
                    onPress={() => switchTo(BUILTIN_NEEDS_YOU_VIEW_ID)}
                  />
                ]
              : []),
            ...orderedViews.map((view) => (
              <CheckRow
                key={view.id}
                radio
                label={view.name}
                checked={activeViewId === view.id}
                onPress={() => switchTo(view.id)}
              />
            ))
          ]}
        </OptionRowList>
      </View>
      {canSave ? <ViewSaveRows controller={controller} onSaveAsNew={onSaveAsNew} /> : null}
    </View>
  )
}

function ViewSaveRows({
  controller,
  onSaveAsNew
}: {
  controller: HostScreenController
  onSaveAsNew: () => void
}) {
  useMobileColorScheme()
  const { settings, state } = controller
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ viewId: string; message: string } | null>(null)
  const edited = hasUnsavedViewEdits(state.view) ? activeSavedView(state.view) : null

  const saveChanges = async (viewId: string) => {
    setSaving(true)
    setError(null)
    const failure = await settings.saveView({ kind: 'changes' })
    setSaving(false)
    setError(failure === null ? null : { viewId, message: failure })
  }

  return (
    <>
      <View style={styles.filterGroup}>
        <OptionRowList>
          {[
            ...(edited
              ? [
                  <Pressable
                    key="save-changes"
                    style={[styles.filterRow, saving && styles.optionRowDisabled]}
                    accessibilityRole="button"
                    accessibilityLabel={`Save changes to ${edited.name}`}
                    accessibilityState={{ busy: saving, disabled: saving }}
                    disabled={saving}
                    onPress={() => void saveChanges(edited.id)}
                  >
                    <Text style={styles.filterRowText} numberOfLines={1}>
                      {`Save changes to ${edited.name}`}
                    </Text>
                    {saving ? <ActivityIndicator size="small" color={colors.textMuted} /> : null}
                  </Pressable>,
                  <Pressable
                    key="revert"
                    style={[styles.filterRow, saving && styles.optionRowDisabled]}
                    accessibilityRole="button"
                    accessibilityLabel={REVERT_VIEW_LABEL}
                    disabled={saving}
                    onPress={() => settings.switchView(edited.id)}
                  >
                    <Text style={styles.filterRowText}>{REVERT_VIEW_LABEL}</Text>
                  </Pressable>
                ]
              : []),
            <DrillRow
              key="save-new"
              label={SAVE_AS_NEW_VIEW_LABEL}
              value=""
              onPress={onSaveAsNew}
            />
          ]}
        </OptionRowList>
      </View>
      {error?.viewId === state.view.activeViewId ? (
        <Text style={styles.optionError} accessibilityRole="alert">
          {error.message}
        </Text>
      ) : null}
    </>
  )
}
