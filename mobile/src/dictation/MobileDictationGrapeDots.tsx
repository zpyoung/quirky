import { useSyncExternalStore } from 'react'
import { View } from 'react-native'
import { DICTATION_GRAPES } from '../../../src/shared/speech/dictation/dictation-audio-meter'
import type { MobileDictationMeter } from '../hooks/mobile-dictation-meter'
import { grapeDotStyle, grapeLift, grapeScale } from './dictation-grape-motion'

const noopSubscribe = () => () => {}
const zeroLevel = () => 0

/** The nine dots, moved by the meter's level without pulling reanimated into the chat/root graph. */
export function MobileDictationGrapeDots({
  meter,
  dotSize,
  color,
  reduceMotion
}: {
  meter: MobileDictationMeter
  dotSize: number
  color: string
  reduceMotion: boolean
}) {
  const energy = useSyncExternalStore(
    reduceMotion ? noopSubscribe : meter.subscribe,
    reduceMotion ? zeroLevel : () => meter.getSnapshot().level,
    zeroLevel
  )
  // A fixed list whose rest sizes all differ, so each size names its dot.
  return DICTATION_GRAPES.map((grape) => (
    <View
      key={grape.base}
      style={[
        grapeDotStyle(dotSize, color),
        {
          transform: [
            { translateY: grapeLift(grape, energy) },
            { scale: grapeScale(grape, energy) }
          ]
        }
      ]}
    />
  ))
}
