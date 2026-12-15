function ThrowingChatView(): never {
  throw new Error('render-throw fixture: this chat view always fails to render')
}

export const chatViewModule = { contract: 1, ChatView: ThrowingChatView }
