import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/runtime-environment-revision'
import { readRuntimeFilePreview } from '@/runtime/runtime-file-read-client'
import { AGENT_SESSION_ATTACHMENT_RANGES_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import { readChatAttachment, type ChatAttachment } from './chat-attachment-reader'

vi.mock(import('@/runtime/runtime-rpc-client'), async (importOriginal) => ({
  ...(await importOriginal()),
  callRuntimeRpc: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))
vi.mock(import('@/runtime/runtime-file-read-client'), async (importOriginal) => ({
  ...(await importOriginal()),
  readRuntimeFilePreview: vi.fn()
}))

const pairing = { id: 'fixture-host', createdAt: 7 }
const text: ChatAttachment = {
  name: 'notes.txt',
  path: '/fixture/agent-session-attachments/0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01/notes.txt',
  image: false,
  target: { kind: 'environment', environmentId: pairing.id },
  sessionId: 'fixture-chat',
  pairingRevision: pairing.createdAt
}

beforeEach(() => {
  vi.resetAllMocks()
  replaceRuntimeEnvironmentRevisions([pairing])
  vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(false)
})

afterEach(() => replaceRuntimeEnvironmentRevisions([]))

describe('attachment previews on older paired hosts', () => {
  it('offers an update rather than inventing a text preview without range support', async () => {
    await expect(readChatAttachment(text)).resolves.toEqual({
      kind: 'download',
      notice: 'Update the host to preview this attachment.',
      updateRequired: true
    })
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    expect(readRuntimeFilePreview).not.toHaveBeenCalled()
  })

  it('uses a path-only attachment range read when the peer lacks session-addressed reads', async () => {
    vi.mocked(runtimeEnvironmentSupportsCapability).mockImplementation(
      async (_host, capability) => capability === AGENT_SESSION_ATTACHMENT_RANGES_CAPABILITY
    )
    const contents = 'Synthetic notes'
    vi.mocked(callRuntimeRpc).mockResolvedValue({
      contentBase64: Buffer.from(contents).toString('base64'),
      size: contents.length,
      bytesRead: contents.length,
      mtimeMs: 1,
      ctimeMs: 1,
      eof: true
    })

    await expect(readChatAttachment(text)).resolves.toEqual({
      kind: 'text',
      text: contents,
      truncated: false
    })
    expect(callRuntimeRpc).toHaveBeenCalledExactlyOnceWith(
      text.target,
      'agentSessionAttachment.read',
      { path: text.path, offset: 0 },
      expect.objectContaining({ expectedEnvironmentPairingRevision: text.pairingRevision })
    )
    expect(readRuntimeFilePreview).not.toHaveBeenCalled()
  })

  it('surfaces a legacy whole-image refusal without retrying via general file reads', async () => {
    const image: ChatAttachment = {
      ...text,
      name: 'image.png',
      path: text.path.replace('notes.txt', 'image.png'),
      image: true
    }
    vi.mocked(callRuntimeRpc).mockRejectedValue(new Error('Attachment was not found in this chat'))

    await expect(readChatAttachment(image)).rejects.toThrow('Attachment was not found in this chat')
    expect(callRuntimeRpc).toHaveBeenCalledExactlyOnceWith(
      image.target,
      'agentSessionAttachment.read',
      { path: image.path },
      expect.objectContaining({ expectedEnvironmentPairingRevision: image.pairingRevision })
    )
    expect(readRuntimeFilePreview).not.toHaveBeenCalled()
  })
})
