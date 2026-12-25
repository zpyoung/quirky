import { useRef, useState } from 'react'
import { NeedsYouButton } from '../src/needs-you/NeedsYouButton'
import { MobileProjectResources } from '../src/project-resources/MobileProjectResources'
import { createProjectResourcesRenderHost } from './project-resources-host'

/** The section of the Items page, with a button that ends the phone's grant on the host. */
export function ProjectResourcesScene() {
  const shared = useRef(true)
  const [client] = useState(() => createProjectResourcesRenderHost(() => shared.current))
  return (
    <>
      <NeedsYouButton
        label="End the grant"
        onPress={() => {
          shared.current = false
        }}
      />
      <MobileProjectResources
        client={client}
        connState="connected"
        workspace="folder:release"
        pluginsHostId={null}
      />
    </>
  )
}
