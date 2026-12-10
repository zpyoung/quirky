import { useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { colors } from '../theme/mobile-theme'
import { themedStyles } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { mobileNativeChatInputStyles as inputStyles } from './mobile-native-chat-input-styles'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerFieldCopy } from './MobileNativeChatComposerFieldCopy'

// The textarea stays focused and keeps its caret visible while a copy draws the text.
const textStyles = themedStyles(() => ({
  clear: { color: 'transparent', caretColor: colors.textPrimary }
}))

function scrollTopOf(event: unknown): number {
  const target =
    typeof event === 'object' && event !== null && 'currentTarget' in event
      ? event.currentTarget
      : null
  return typeof target === 'object' &&
    target !== null &&
    'scrollTop' in target &&
    typeof target.scrollTop === 'number'
    ? target.scrollTop
    : 0
}

/** The composer's text field on the page, where a copy laid over the field draws skills and live dictation. */
export function MobileNativeChatComposerField({
  value,
  skillToken,
  dictationPreview = null,
  placeholder,
  onWebPaste,
  ref,
  ...props
}: MobileNativeChatComposerFieldProps) {
  useMobileColorScheme()
  const [scrollTop, setScrollTop] = useState(0)
  const [fieldHeight, setFieldHeight] = useState(0)
  const copied = Boolean(skillToken || dictationPreview)
  // One tree whether or not a skill or dictation preview leads: swapping it would remount the field and drop focus.
  return (
    <View
      style={styles.frame}
      onLayout={(event) => setFieldHeight(event.nativeEvent.layout.height)}
    >
      {copied ? (
        <MobileNativeChatComposerFieldCopy
          value={value}
          skillToken={skillToken}
          dictationPreview={dictationPreview}
          fieldHeight={fieldHeight}
          scrollTop={scrollTop}
        />
      ) : null}
      <TextInput
        ref={ref}
        value={value}
        style={copied ? [inputStyles.input, textStyles.clear] : inputStyles.input}
        // Only the copy reads it, and there is a copy only while a skill leads.
        onScroll={skillToken ? (event) => setScrollTop(scrollTopOf(event)) : undefined}
        placeholder={dictationPreview ? undefined : placeholder}
        {...props}
        {...(onWebPaste ? { onPaste: onWebPaste } : {})}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    overflow: 'hidden'
  }
})
