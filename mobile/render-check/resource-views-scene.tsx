import { useState } from 'react'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../src/shared/host-runtime-capabilities'
import { resourceViewOwnerHost } from '../../src/shared/plugins/resource-view-owner-host.test-fixture'
import { MobileSavedViewsPage } from '../src/resource-views/MobileSavedViewsPage'
import type { RpcClient } from '../src/transport/rpc-client'

/** One paired computer that answers what the page asks for, from fixed data that is not private. */
function createRenderClient(): RpcClient {
  const host = resourceViewOwnerHost()
  return {
    sendRequest: async (method, params) => ({
      id: method,
      ok: true,
      result:
        method === 'status.get'
          ? { capabilities: [PLUGIN_RESOURCE_VIEWS_CAPABILITY] }
          : host.answer(method, params),
      _meta: { runtimeId: 'render-check' }
    }),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

/** A proposal that waits for the owner, who saves it, opens it and removes it. */
export function ResourceViewsScene() {
  const [client] = useState(createRenderClient)
  return (
    <MobileSavedViewsPage
      client={client}
      connState="connected"
      workspace="folder:render-check"
      onClose={() => {}}
    />
  )
}
