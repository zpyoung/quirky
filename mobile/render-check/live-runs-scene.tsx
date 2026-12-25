import { useState } from 'react'
import { MobileLiveRunsPage } from '../src/live-runs/MobileLiveRunsPage'
import { createLiveRunsRenderHost } from './live-runs-host'

/** The runs of one paired computer, then of one whose Quirky is too old to share any. */
export function LiveRunsScene() {
  const [current] = useState(() => createLiveRunsRenderHost('current'))
  const [older] = useState(() => createLiveRunsRenderHost('older'))
  const [client, setClient] = useState(current)
  return (
    <MobileLiveRunsPage
      client={client}
      connState="connected"
      workspace="folder:render-check"
      onClose={() => setClient(older)}
      onOpenNeedsYou={() => {}}
    />
  )
}
