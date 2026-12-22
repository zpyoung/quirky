import type { ReactNode } from 'react'
import { Pressable } from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'

/** A toolbar button of the Tasks screen; it does nothing until the screen's saved state is loaded. */
export function TaskSegmentButton({
  ready,
  onPress,
  children,
  iconOnly,
  accessibilityLabel
}: {
  ready: boolean
  onPress: () => void
  children: ReactNode
  iconOnly?: boolean
  accessibilityLabel?: string
}) {
  return (
    <Pressable
      accessibilityRole={iconOnly ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      style={iconOnly ? styles.segmentIconButton : styles.segmentButton}
      disabled={!ready}
      onPress={() => {
        if (!ready) {
          return
        }
        onPress()
      }}
    >
      {children}
    </Pressable>
  )
}
