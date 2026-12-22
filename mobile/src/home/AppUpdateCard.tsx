import { ArrowUpFromLine, X } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { colors } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { hostCardFrameStyles } from '../components/mobile-host-card-frame-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** Home's update notice, drawn in the host card's frame so it reads as part of that list. */
export function AppUpdateCard(props: {
  version: string
  onPress: () => void
  onDismiss: () => void
}) {
  useMobileColorScheme()
  const title = `Quirky ${props.version} is available`
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, tap to update`}
        style={({ pressed }) => [styles.cardMain, pressed && styles.cardPressed]}
        onPress={props.onPress}
      >
        <View style={styles.icon}>
          <ArrowUpFromLine size={20} strokeWidth={1.75} color={colors.textPrimary} />
        </View>
        <View style={styles.main}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            Tap to update
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Dismiss Quirky ${props.version} update`}
        hitSlop={8}
        style={({ pressed }) => [styles.actionButton, pressed && styles.actionButtonPressed]}
        onPress={props.onDismiss}
      >
        <X size={16} color={colors.textSecondary} />
      </Pressable>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  ...hostCardFrameStyles(),
  title: { color: colors.textPrimary, fontSize: 15, fontWeight: '600', lineHeight: 20 },
  subtitle: { color: colors.textSecondary, fontSize: 12, lineHeight: 16 }
}))
