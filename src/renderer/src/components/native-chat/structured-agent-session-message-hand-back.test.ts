// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { formatScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'
import { structuredAgentSessionSendBody } from '../../../../shared/structured-agent-session-send-mutation'
import {
  clearNativeChatComposerDraftsForTests,
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey
} from './native-chat-composer-draft-store'
import { handBackStructuredAgentSessionMessage } from './structured-agent-session-message-hand-back'

afterEach(() => clearNativeChatComposerDraftsForTests())

it('gives a message back to its conversation draft, each image on the host it lives on', () => {
  const body = structuredAgentSessionSendBody('look at these', [
    { path: '/remote/a.png', previewUri: '/remote/a.png', connectionId: 'ssh-1' },
    { path: '/local/b.png', previewUri: '/local/b.png' }
  ])
  expect(handBackStructuredAgentSessionMessage('session-1', 'm1', body, ['ssh-1', null])).toBe(true)
  const draft = readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey('session-1'))
  expect(draft.text).toBe('look at these')
  expect(draft.images).toEqual([
    { id: 'returned-m1-1', path: '/remote/a.png', connectionId: 'ssh-1' },
    { id: 'returned-m1-2', path: '/local/b.png' }
  ])
})

it('gives back an avatar message without the screen context it was sent with', () => {
  const context = formatScreenContextEnvelope({
    windowId: 'window-1',
    label: 'Folder workspace',
    view: 'terminal',
    worktreeId: 'folder-1',
    hostId: 'remote-host',
    tab: null,
    file: null
  })
  const body = structuredAgentSessionSendBody(`${context}\nstart the rounding fix`, [])
  handBackStructuredAgentSessionMessage('session-1', 'm1', body)
  const draft = readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey('session-1'))
  expect(draft.text).toBe('start the rounding fix')
})
