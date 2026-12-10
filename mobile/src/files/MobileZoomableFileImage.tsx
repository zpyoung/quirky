import { MobilePanZoomImage } from '../components/MobilePanZoomImage'
import { Image, Platform, ScrollView, View } from 'react-native'
import { filePreviewStyles as styles } from './mobile-file-preview-styles'

type ImageProps = {
  uri: string
  label: string
  width: number
  height: number
  onError?: () => void
}

export function MobileZoomableFileImage(props: ImageProps) {
  return Platform.OS === 'web' ? (
    <MobilePanZoomImage
      key={props.uri}
      uri={props.uri}
      label={props.label}
      onError={props.onError}
    />
  ) : (
    <View style={styles.imageContainer}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.imageScrollContent}
        maximumZoomScale={4}
        minimumZoomScale={1}
        centerContent
      >
        <Image
          source={{ uri: props.uri }}
          style={[styles.image, { width: props.width, height: props.height }]}
          resizeMode="contain"
          onError={props.onError}
          accessibilityLabel={props.label}
        />
      </ScrollView>
    </View>
  )
}
