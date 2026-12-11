import type { ReactNode } from 'react'
import { Pressable, Text, type PressableProps } from 'react-native'
import { styles } from './mobile-source-control-styles'

export function MobileScmAction({
  children,
  destructive,
  onPress,
  disabled,
  accessibilityState,
  numberOfLines
}: Pick<PressableProps, 'onPress' | 'disabled' | 'accessibilityState'> & {
  children: ReactNode
  destructive?: boolean
  numberOfLines?: number
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityState={accessibilityState}
      style={styles.bulkButton}
      accessibilityRole="button"
    >
      <Text
        numberOfLines={numberOfLines}
        style={destructive ? styles.abortText : styles.bulkButtonText}
      >
        {children}
      </Text>
    </Pressable>
  )
}
