import { useState } from 'react'
import { View } from 'react-native'
import { MobileNativeChatCandidates } from '../src/session/MobileNativeChatCandidates'
import { createCandidateCheckpointsSource } from './candidate-checkpoints-host'

/** The real candidate checkpoints row and sheet, over a scripted host. */
export function CandidateCheckpointsScene() {
  const [source] = useState(createCandidateCheckpointsSource)
  return (
    <View>
      <MobileNativeChatCandidates source={source} busy={false} />
    </View>
  )
}
