import * as React from 'react'
import * as ReactDom from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import type { CHAT_VIEW_KIT_MODULE_IDS } from '../../../../shared/plugins/plugin-chat-view'
import * as kit from './chat-view-kit'

export type ChatViewKitModules = Readonly<
  Record<(typeof CHAT_VIEW_KIT_MODULE_IDS)[number], Readonly<Record<string, unknown>>>
>

declare global {
  var __quirkyChatViewKit1: ChatViewKitModules | undefined
}

/** A built view takes a default import of each module too. */
function withDefault(namespace: object): Readonly<Record<string, unknown>> {
  return { default: namespace, ...namespace }
}

/** Publishes React and the kit where built views read them; safe to call more than once. */
export function installChatViewKitGlobal(): ChatViewKitModules {
  globalThis.__quirkyChatViewKit1 ??= {
    react: withDefault(React),
    'react-dom': withDefault(ReactDom),
    'react/jsx-runtime': withDefault(jsxRuntime),
    '@quirky/plugin-sdk/chat-view': withDefault(kit)
  }
  return globalThis.__quirkyChatViewKit1
}
