import { hostMethod } from './host-method-definition'
import { sessionAccessSupportParams, sessionAccessSupportResult } from './session-access'
import { sessionContinueChatParams, sessionContinueChatResult } from './session-continuation'
import {
  sessionReadChatParams,
  sessionReadChatResult,
  sessionReadReplyParams,
  sessionReadReplyResult,
  sessionStartChatParams,
  sessionStartChatResult
} from './session-chats'

/** Chats that a plugin starts with limits of their own, and what this host can hold them to. */
export const sessionChatMethods = [
  hostMethod(
    'sessions.startChat',
    'sessions:manage',
    true,
    sessionStartChatParams,
    sessionStartChatResult
  ),
  hostMethod(
    'sessions.continueChat',
    'sessions:manage',
    true,
    sessionContinueChatParams,
    sessionContinueChatResult
  ),
  hostMethod(
    'sessions.readChat',
    'sessions:manage',
    false,
    sessionReadChatParams,
    sessionReadChatResult
  ),
  hostMethod(
    'sessions.readReply',
    'sessions:manage',
    false,
    sessionReadReplyParams,
    sessionReadReplyResult
  ),
  hostMethod(
    'sessions.accessSupport',
    'sessions:manage',
    false,
    sessionAccessSupportParams,
    sessionAccessSupportResult
  )
]
