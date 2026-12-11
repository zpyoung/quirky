import '../unused-default-rpc-methods.test-fixture'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import {
  AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  RUNTIME_CAPABILITIES
} from '../../../../shared/protocol-version'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import {
  claimAgentSessionAttachmentsInTransaction,
  readAgentSessionAttachmentAvailableSessions,
  recordAgentSessionAttachmentUploadOwner
} from '../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from './structured-agent-session-attachments'
import { isMobileE2EETextPayloadWithinLimit } from '../mobile-e2ee-outbound-admission'
import {
  clearStructuredHostStub,
  hostCalls,
  installStructuredHostStub,
  STRUCTURED_CLIENT
} from './structured-agent-session-rpc.test-fixture'

let root: string
let store: AgentSessionAttachmentStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-attachment-rpc-'))
  const { db } = openTestJournalHostDatabase(root)
  store = new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
    hasSession: (sessionId) => sessionId === 'session-alpha' || sessionId === 'session-beta',
    readAvailableSessions: (uploadId, callerKey, sessionId) =>
      readAgentSessionAttachmentAvailableSessions(db, uploadId, callerKey, sessionId),
    recordUploadOwner: (uploadId, sessionId, callerKey) =>
      recordAgentSessionAttachmentUploadOwner(db, uploadId, sessionId, callerKey)
  })
  setAgentSessionAttachmentStore(store)
  installStructuredHostStub()
  hostCalls.sessionAgent.mockImplementation((id) =>
    id === 'session-alpha' || id === 'session-beta' ? 'claude' : null
  )
})

afterEach(async () => {
  store.clearInFlightForTests()
  setAgentSessionAttachmentStore(null)
  clearStructuredHostStub()
  closeTestJournalHostDatabase(root)
  await rm(root, { recursive: true, force: true })
})

async function call(
  method: string,
  params: unknown,
  client: {
    pairedDeviceId?: string
    clientKind?: 'runtime' | 'mobile'
    clientCapabilities?: string[]
  }
): Promise<RpcResponse> {
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attachment methods read only the host-install hook and runtime id.
    runtime: {
      getRuntimeId: () => 'runtime-1',
      ensureStructuredAgentSessionHost: async () => {}
    } as unknown as QuirkyRuntimeService,
    methods: STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS
  })
  const replies: RpcResponse[] = []
  await dispatcher.dispatchStreaming(
    { id: 'request-1', authToken: 'token', method, params },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher writes serialized RpcResponse frames.
    (raw) => replies.push(JSON.parse(raw) as RpcResponse),
    client
  )
  if (!replies[0]) {
    throw new Error(`no reply for ${method}`)
  }
  return replies[0]
}

function result<T>(response: RpcResponse): T {
  if (!response.ok) {
    throw new Error(`refused: ${JSON.stringify(response)}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the result shape its method returns.
  return response.result as T
}

const CLIENT_A = { ...STRUCTURED_CLIENT, pairedDeviceId: 'device-a' }
const CLIENT_B = { ...STRUCTURED_CLIENT, pairedDeviceId: 'device-b' }

async function uploadBytes(name: string, bytes: Buffer): Promise<string> {
  const { uploadId } = result<{ uploadId: string }>(
    await call(
      'agentSessionAttachment.uploadStart',
      { sessionId: 'session-alpha', name, byteLength: bytes.byteLength },
      CLIENT_A
    )
  )
  const chunk = 384 * 1024
  for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
    result(
      await call(
        'agentSessionAttachment.uploadAppend',
        {
          uploadId,
          offset,
          contentBase64: bytes.subarray(offset, offset + chunk).toString('base64')
        },
        CLIENT_A
      )
    )
  }
  return result<{ path: string }>(
    await call('agentSessionAttachment.uploadCommit', { uploadId }, CLIENT_A)
  ).path
}

describe('agentSessionAttachment.*', () => {
  it('is advertised, so a client can tell a host with the store from an older one', () => {
    expect(RUNTIME_CAPABILITIES).toContain(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)
    expect(RUNTIME_CAPABILITIES).toContain(AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY)
  })

  it('stores an upload for the chat and hands back the server path', async () => {
    const { uploadId } = result<{ uploadId: string }>(
      await call(
        'agentSessionAttachment.uploadStart',
        { sessionId: 'session-alpha', name: 'shot.png', byteLength: 3 },
        CLIENT_A
      )
    )
    result(
      await call(
        'agentSessionAttachment.uploadAppend',
        { uploadId, offset: 0, contentBase64: Buffer.from('png').toString('base64') },
        CLIENT_A
      )
    )
    const stored = result<{ path: string; name: string }>(
      await call('agentSessionAttachment.uploadCommit', { uploadId }, CLIENT_A)
    )
    expect(stored.name).toBe('shot.png')
    expect(stored.path.startsWith(store.rootDir)).toBe(true)
    expect(await readFile(stored.path, 'utf8')).toBe('png')

    const preview = await call('agentSessionAttachment.read', { path: stored.path }, CLIENT_A)
    expect(preview).toMatchObject({ ok: true, result: { isBinary: true, mimeType: 'image/png' } })
  })

  it('reads text and binary attachments in bounded ranges without admitting paths outside the store', async () => {
    const contents = Buffer.from('é'.repeat(200_000))
    const path = await uploadBytes('Pasted text.txt', contents)
    const read = async (offset: number) =>
      result<{ contentBase64: string; eof: boolean; bytesRead: number }>(
        await call('agentSessionAttachment.read', { path, offset }, CLIENT_A)
      )
    const first = await read(0)
    const last = await read(first.bytesRead)
    expect(first).toMatchObject({ bytesRead: 384 * 1024, eof: false })
    expect(last.eof).toBe(true)
    expect(
      Buffer.concat([first, last].map((chunk) => Buffer.from(chunk.contentBase64, 'base64')))
    ).toEqual(contents)
    const outsidePath = join(root, 'outside.txt')
    await writeFile(outsidePath, 'Synthetic file outside the attachment store')
    for (const sessionId of ['session-alpha', undefined]) {
      expect(
        await call(
          'agentSessionAttachment.read',
          { path: outsidePath, sessionId, offset: 0 },
          CLIENT_A
        )
      ).toMatchObject({
        ok: false,
        error: { message: 'Attachment was not found in this chat' }
      })
    }
  })

  it('lets only the uploader preview its draft, then shares it within the attaching chat', async () => {
    const bytes = Buffer.from('Shared notes')
    const path = await uploadBytes('notes.txt', bytes)
    const accepted = { ok: true, result: { contentBase64: bytes.toString('base64') } }
    const refused = { ok: false, error: { message: 'Attachment was not found in this chat' } }
    const read = (client: typeof CLIENT_A, sessionId?: string) =>
      call('agentSessionAttachment.read', { path, offset: 0, sessionId }, client)

    expect(await read(CLIENT_A, 'session-alpha')).toMatchObject(accepted)
    expect(await read(CLIENT_A)).toMatchObject(accepted)
    expect(await read(CLIENT_A, 'session-beta')).toMatchObject(refused)
    expect(await read(CLIENT_B, 'session-alpha')).toMatchObject(refused)
    expect(await read(CLIENT_B)).toMatchObject(refused)

    openTestJournalHostDatabase(root).transaction((db) =>
      claimAgentSessionAttachmentsInTransaction(db, {
        stateDirectory: root,
        sessionId: 'session-alpha',
        publisherKey: CLIENT_A.pairedDeviceId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `@${path}` }] },
        required: true,
        now: 0
      })
    )
    expect(await read(CLIENT_B, 'session-alpha')).toMatchObject(accepted)
    expect(await read(CLIENT_B, 'session-beta')).toMatchObject(refused)
    expect(await read(CLIENT_B)).toMatchObject(accepted)

    hostCalls.sessionAgent.mockReturnValue(null)
    expect(await read(CLIENT_A, 'session-alpha')).toMatchObject(refused)
    expect(await read(CLIENT_A)).toMatchObject(refused)
    expect(await read(CLIENT_B, 'session-alpha')).toMatchObject(refused)
    expect(await read(CLIENT_B)).toMatchObject(refused)
  })

  it('does not offer a desktop-only draft to a paired chat reader', async () => {
    const path = await store.storeFile('notes.txt', Buffer.from('Unsent notes'))
    for (const sessionId of ['session-alpha', undefined]) {
      expect(
        await call('agentSessionAttachment.read', { path, offset: 0, sessionId }, CLIENT_A)
      ).toMatchObject({
        ok: false,
        error: { message: 'Attachment was not found in this chat' }
      })
    }
  })

  it('refuses a client that cannot read structured sessions', async () => {
    const response = await call(
      'agentSessionAttachment.uploadStart',
      { sessionId: 'session-alpha', name: 'shot.png', byteLength: 3 },
      { clientKind: 'runtime', clientCapabilities: [] }
    )
    expect(response).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('structured_agent_session_unsupported') }
    })
  })

  it('refuses a declared size over the attachment limit before storing anything', async () => {
    const response = await call(
      'agentSessionAttachment.uploadStart',
      { sessionId: 'session-alpha', name: 'big.bin', byteLength: 51 * 1024 * 1024 },
      CLIENT_A
    )
    expect(response.ok).toBe(false)
  })

  it("keeps one client's upload out of another's reach", async () => {
    const { uploadId } = result<{ uploadId: string }>(
      await call(
        'agentSessionAttachment.uploadStart',
        { sessionId: 'session-alpha', name: 'a.txt', byteLength: 1 },
        CLIENT_A
      )
    )
    const response = await call('agentSessionAttachment.uploadCommit', { uploadId }, CLIENT_B)
    expect(response).toMatchObject({ ok: false })
    expect(store.isUploadInFlight(uploadId)).toBe(true)
  })

  it('refuses an upload for a chat this host does not hold', async () => {
    const response = await call(
      'agentSessionAttachment.uploadStart',
      { sessionId: 'session-elsewhere', name: 'a.txt', byteLength: 1 },
      CLIENT_A
    )
    expect(response).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('not on this host') }
    })
  })

  it('answers a remote preview of an image over 3 MiB with a small refusal, not an oversized reply', async () => {
    const path = await uploadBytes('big.png', Buffer.alloc(3.5 * 1024 * 1024, 7))
    const replies: string[] = []
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attachment methods read only the host-install hook and runtime id.
      runtime: {
        getRuntimeId: () => 'runtime-1',
        ensureStructuredAgentSessionHost: async () => {}
      } as unknown as QuirkyRuntimeService,
      methods: STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS
    })
    await dispatcher.dispatchStreaming(
      {
        id: 'request-big',
        authToken: 'token',
        method: 'agentSessionAttachment.read',
        params: { path }
      },
      (raw) => replies.push(raw),
      { ...CLIENT_A, clientKind: 'runtime' }
    )
    expect(replies).toHaveLength(1)
    expect(isMobileE2EETextPayloadWithinLimit(replies[0] ?? '')).toBe(true)
    expect(JSON.parse(replies[0] ?? '{}')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('file_too_large') }
    })
  })
})
