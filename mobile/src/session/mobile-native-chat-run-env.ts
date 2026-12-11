import { createContext, useContext } from 'react'
import {
  DEFAULT_NATIVE_CHAT_WORK_DETAIL,
  type NativeChatWorkDetail
} from '../../../src/shared/native-chat-appearance-settings'

/** What every work run in a chat reads from the chat around it. */
export type MobileNativeChatRunEnv = {
  /** How settled runs open by default. */
  workDetail: NativeChatWorkDetail
  /** Phone clock minus host clock; absent when no host clock reference arrived, which omits a
   *  live run's elapsed time rather than mixing clocks. */
  hostClockOffsetMs?: number
}

const DEFAULT_RUN_ENV: MobileNativeChatRunEnv = { workDetail: DEFAULT_NATIVE_CHAT_WORK_DETAIL }

export const MobileNativeChatRunEnvContext = createContext<MobileNativeChatRunEnv>(DEFAULT_RUN_ENV)

export function useMobileNativeChatRunEnv(): MobileNativeChatRunEnv {
  return useContext(MobileNativeChatRunEnvContext)
}
