import { createContext } from 'react'
import type { RpcClient } from './rpc-client'
import type { ConnectionState } from './types'

// An absent provider means this workspace runs directly on the paired host.
export const WorkspaceServerContext = createContext<
  | {
      client: RpcClient | null
      state: ConnectionState
      desktopCapabilities?: readonly string[]
      desktopClient?: RpcClient | null
    }
  | undefined
>(undefined)
