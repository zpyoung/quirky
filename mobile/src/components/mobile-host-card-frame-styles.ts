import { StyleSheet } from 'react-native'
import { colors, radii, spacing } from '../theme/mobile-theme'

/** The frame, icon well and trailing button of a Home host card; call it inside a themed factory. */
export function hostCardFrameStyles() {
  return StyleSheet.create({
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: radii.card,
      backgroundColor: colors.bgPanel,
      borderWidth: 1,
      borderColor: colors.borderSubtle,
      overflow: 'hidden'
    },
    cardMain: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: spacing.md,
      paddingVertical: 12
    },
    cardPressed: { backgroundColor: colors.bgRaised },
    icon: {
      width: 46,
      height: 46,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.bgRaised,
      marginRight: 14
    },
    main: { flex: 1, minWidth: 0, marginRight: spacing.sm },
    actionButton: {
      width: 40,
      height: 40,
      marginHorizontal: spacing.xs,
      borderRadius: radii.row,
      alignItems: 'center',
      justifyContent: 'center'
    },
    actionButtonPressed: {
      backgroundColor: colors.bgRaised
    }
  })
}
