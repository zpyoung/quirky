import { useState } from 'react'
import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../src/shared/mercury-learning'
import { recordBotsCapability } from '../src/bots/bot-hosts'
import { MobileMercuryLearning } from '../src/bots/MobileMercuryLearning'
import { createMercuryLearningRenderHost } from './mercury-learning-host'

const HOST_ID = 'render-check-host'

recordBotsCapability(HOST_ID, [MERCURY_LEARNING_CAPABILITY, MERCURY_LEARNING_PHONE_CAPABILITY])

/** Planner's learning panel above Helper's, so a skill shared from Planner is seen arriving in
 *  Helper as its own pending review. */
export function MercuryLearningScene() {
  const [shared, setShared] = useState(0)
  const [client] = useState(() => createMercuryLearningRenderHost(() => setShared((n) => n + 1)))
  return (
    <>
      <MobileMercuryLearning hostId={HOST_ID} client={client} connected botId="bot-1" />
      <MobileMercuryLearning
        key={shared}
        hostId={HOST_ID}
        client={client}
        connected
        botId="bot-2"
      />
    </>
  )
}
