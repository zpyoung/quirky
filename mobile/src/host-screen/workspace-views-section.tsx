import { Text, View } from 'react-native'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID
} from '../../../src/shared/workspace-view/workspace-view-ui'
import {
  ALL_VIEW_LABEL,
  NEEDS_YOU_VIEW_LABEL,
  WORKSPACE_VIEWS_LABEL
} from '../worktree/workspace-options-copy'
import { hostScreenStyles as styles } from './host-screen-styles'
import type { HostScreenController } from './use-host-screen-controller'
import { CheckRow, OptionRowList } from './workspace-option-rows'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** The desktop's views to switch between; the choice stays on this phone, and none can be saved here. */
export function WorkspaceViewsSection({ controller }: { controller: HostScreenController }) {
  useMobileColorScheme()
  const { settings, state, needsYouCount } = controller
  const { activeViewId, hiddenBuiltinViews, savedViews } = state.view
  const orderedViews = [...savedViews].sort((a, b) => Number(b.starred) - Number(a.starred))
  const showsNeedsYou = !hiddenBuiltinViews.includes(BUILTIN_NEEDS_YOU_VIEW_ID)
  if (!showsNeedsYou && orderedViews.length === 0) {
    return null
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
              onPress={() => settings.switchView(ALL_WORKSPACE_VIEW_ID)}
            />,
            ...(showsNeedsYou
              ? [
                  <CheckRow
                    key={BUILTIN_NEEDS_YOU_VIEW_ID}
                    radio
                    label={NEEDS_YOU_VIEW_LABEL}
                    detail={String(needsYouCount)}
                    checked={activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID}
                    onPress={() => settings.switchView(BUILTIN_NEEDS_YOU_VIEW_ID)}
                  />
                ]
              : []),
            ...orderedViews.map((view) => (
              <CheckRow
                key={view.id}
                radio
                label={view.name}
                checked={activeViewId === view.id}
                onPress={() => settings.switchView(view.id)}
              />
            ))
          ]}
        </OptionRowList>
      </View>
    </View>
  )
}
