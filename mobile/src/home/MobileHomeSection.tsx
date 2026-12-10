import type { ReactNode } from 'react'
import { ScrollView, StyleSheet } from 'react-native'
import { spacing } from '../theme/mobile-theme'

export function MobileHomeSection({
  bottomInset,
  contentMaxWidth,
  children
}: {
  bottomInset: number
  contentMaxWidth: number
  children: ReactNode
}) {
  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        { maxWidth: contentMaxWidth, paddingBottom: bottomInset + spacing.lg }
      ]}
    >
      {children}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  content: { width: '100%', alignSelf: 'center', paddingHorizontal: spacing.lg }
})
