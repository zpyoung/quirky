import { createContext } from 'react'
import type { NativeChatSubagentDetails } from '../../../src/shared/native-chat-subagent-details'

export const MobileNativeChatSubagentDetailsContext = createContext<ReadonlyMap<
  string,
  NativeChatSubagentDetails
> | null>(null)
