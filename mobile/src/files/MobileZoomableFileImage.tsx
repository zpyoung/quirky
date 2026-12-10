import { useRef, useState, type PointerEvent } from 'react'
import { Image, Platform, ScrollView, View } from 'react-native'
import { filePreviewStyles as styles } from './mobile-file-preview-styles'

type ImageProps = {
  uri: string
  label: string
  width: number
  height: number
  onError?: () => void
}
type Point = { x: number; y: number }
const FIT = { scale: 1, x: 0, y: 0 }

export function MobileZoomableFileImage(props: ImageProps) {
  return Platform.OS === 'web' ? (
    <WebImage key={props.uri} {...props} />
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

function WebImage({ uri, label, onError }: ImageProps) {
  const points = useRef(new Map<number, Point>())
  const [view, setView] = useState(FIT)
  const end = (event: PointerEvent<HTMLDivElement>) => {
    points.current.delete(event.pointerId)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const last = points.current.get(event.pointerId)
    if (!last) {
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    points.current.set(event.pointerId, point)
    const other = [...points.current].find(([id]) => id !== event.pointerId)?.[1]
    const rect = event.currentTarget.getBoundingClientRect()
    const delta = { x: point.x - last.x, y: point.y - last.y }
    setView((previous) => {
      let { scale, x, y } = previous
      if (other && points.current.size === 2) {
        const nextScale = Math.max(
          1,
          Math.min(
            4,
            (scale * Math.hypot(point.x - other.x, point.y - other.y)) /
              Math.max(1, Math.hypot(last.x - other.x, last.y - other.y))
          )
        )
        const cx = (last.x + other.x - rect.width) / 2 - rect.left
        const cy = (last.y + other.y - rect.height) / 2 - rect.top
        x += (cx - x) * (1 - nextScale / scale) + delta.x / 2
        y += (cy - y) * (1 - nextScale / scale) + delta.y / 2
        scale = nextScale
      } else if (!other && scale > 1) {
        x += delta.x
        y += delta.y
      } else {
        return previous
      }
      const maxX = (rect.width * (scale - 1)) / 2
      const maxY = (rect.height * (scale - 1)) / 2
      return { scale, x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) }
    })
  }
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        position: 'relative',
        touchAction: 'none'
      }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        points.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() =>
        setView((previous) => (previous.scale === 1 ? { ...FIT, scale: 2.5 } : FIT))
      }
    >
      <img
        src={uri}
        alt={label}
        onError={onError}
        draggable={false}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          pointerEvents: 'none'
        }}
      />
    </div>
  )
}
