import { useState } from 'react'
import { Image, Pressable, Text } from 'react-native'
import { openExternalLink } from '../platform/external-link'
import { styles } from './mobile-markdown-styles'

export function GitHubAttachmentImage({
  href,
  uri,
  alt
}: {
  href: string
  uri: string
  alt: string
}) {
  const [failedUri, setFailedUri] = useState<string>()
  const label = alt || 'Open image on GitHub'
  return (
    <Pressable
      style={styles.imageFrame}
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => openExternalLink(href)}
    >
      {failedUri === uri ? (
        <Text style={styles.link}>{label}</Text>
      ) : (
        <Image
          source={{ uri, cache: 'reload' }}
          referrerPolicy="no-referrer"
          style={{ width: '100%', aspectRatio: 16 / 9 }}
          resizeMode="contain"
          accessibilityLabel={alt || 'GitHub attachment'}
          onError={() => setFailedUri(uri)}
        />
      )}
    </Pressable>
  )
}
