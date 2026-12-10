import { describe, expect, it } from 'vitest'
import { formatNativeChatFileReference } from './agent-image-paste'
import { chatFileReferences } from './native-chat-file-attachments'
import {
  MAX_PROMPT_BYTES,
  SendBody,
  structuredChatPromptFits
} from './rpc-contract/structured-agent-session-message-params'

const path =
  '/Users/me/Quirky state/agent-session-attachments/2da6dc10-8243-4294-900a-0cc48d182854/Pasted text.txt'

describe('chat attachments in the existing wire body', () => {
  it('finds the exact quoted file without treating fenced examples or other paths as attachments', () => {
    const token = formatNativeChatFileReference(path)
    const text = `Look at ${token} next.\n\n~~~text\n${token}\n~~~\n@/workspace/regular.txt`
    const files = chatFileReferences(text)
    expect(files).toEqual([{ path, name: 'Pasted text.txt', from: 8, to: 8 + token.length }])
    expect(text.slice(files[0]?.from, files[0]?.to)).toBe(token)
  })

  it('counts escaped and multibyte message bytes together with the image block', () => {
    const image = { type: 'image-ref', path: '/tmp/marked.png' } as const
    const text = { type: 'text', text: '\\🥝\n'.repeat(4000) } as const
    const remaining = MAX_PROMPT_BYTES - Buffer.byteLength(JSON.stringify([text, image]), 'utf8')
    const fullText = `${text.text}${'x'.repeat(remaining)}`
    const full = [{ ...text, text: fullText }, image]
    const over = [{ ...text, text: `${fullText}é` }, image]
    for (const [body, fits] of [
      [full, true],
      [over, false]
    ] as const) {
      expect(structuredChatPromptFits(body)).toBe(fits)
      expect(SendBody.safeParse({ kind: 'message', role: 'user', blocks: body }).success).toBe(fits)
    }
  })
})
