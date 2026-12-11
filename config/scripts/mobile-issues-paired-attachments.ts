import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { sendSupportRoutedCallOnRuntime } from '../../src/main/ipc/runtime-environments/runtime-environment-runtime-pinned-send'
import { DEVICE_REGISTRY_FILENAME } from '../../src/main/runtime/mobile-pairing-files'
import {
  ISSUE_ATTACHMENT_CHUNK_BYTES,
  ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY,
  readIssueAttachmentBytes,
  type IssueAttachment,
  type IssueAttachmentChunk
} from '../../src/shared/issues/issue-attachments'
import type { IssueCreateResult, IssueDetail } from '../../src/shared/issues/issue-types'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/paired-runtime-connection'
import { sendRemoteRuntimeRequest } from '../../src/shared/remote-runtime-client'
import {
  ISSUES_ATTACHMENT_RPC_METHOD as methods,
  type IssueAttachmentRead
} from '../../src/shared/rpc-contract/issues-params'
import type { RuntimeRpcResponse } from '../../src/shared/runtime-rpc-envelope'
import {
  pairMobileClient,
  type PairedMobileClient
} from '../../tests/e2e/helpers/paired-mobile-client'
import {
  OUTSIDE_TARGET,
  requirePairedStatus,
  TARGET,
  withPairedIssuesOwner
} from './mobile-issues-paired-owner'

const storedDevicesSchema = z.array(
  z.object({ deviceId: z.string(), scope: z.literal('mobile'), lastSeenAt: z.number().positive() })
)

async function assertStoredDevice(profile: string, deviceId: string) {
  const stored = storedDevicesSchema.safeParse(
    JSON.parse(await readFile(join(profile, DEVICE_REGISTRY_FILENAME), 'utf8'))
  )
  if (!stored.success || stored.data.length !== 1 || stored.data[0]?.deviceId !== deviceId) {
    throw new Error('The scratch owner did not persist exactly its authenticated mobile identity')
  }
}

function expectNoBytes(reply: RuntimeRpcResponse<unknown>, code: string, runtimeId: string) {
  expect(!reply.ok && reply.error.code).toBe(code)
  expect(reply._meta?.runtimeId).toBe(runtimeId)
  expect('result' in reply).toBe(false)
  expect(!reply.ok && 'data' in reply.error).toBe(false)
}

async function createIssue(phone: PairedMobileClient, target: typeof TARGET, title: string) {
  const created = await phone.call<IssueCreateResult>('issues.create', {
    target,
    kind: 'task',
    title
  })
  if (created.kind !== 'created') {
    throw new Error('The scratch issue was not created')
  }
  return { target, id: created.issue.id }
}

async function attachAndRead(
  phone: PairedMobileClient,
  title: string,
  bytes: Buffer
): Promise<IssueAttachmentRead> {
  const ref = await createIssue(phone, TARGET, title)
  const file = await phone.call<IssueAttachment>(methods.start, {
    target: ref.target,
    name: 'fixture-notes.txt',
    byteLength: bytes.length
  })
  for (let offset = 0; offset < bytes.length; offset += ISSUE_ATTACHMENT_CHUNK_BYTES) {
    await phone.call(methods.append, {
      attachmentId: file.id,
      offset,
      contentBase64: bytes
        .subarray(offset, offset + ISSUE_ATTACHMENT_CHUNK_BYTES)
        .toString('base64')
    })
  }
  await phone.call(methods.commit, { ...ref, attachmentIds: [file.id] })
  const { attachments } = await phone.call<IssueDetail>('issues.get', ref)
  expect(attachments).toEqual([
    { id: file.id, name: 'fixture-notes.txt', byteLength: bytes.length }
  ])
  const read = { ...ref, attachmentId: file.id, offset: 0 }
  const offsets: number[] = []
  const returned = await readIssueAttachmentBytes(bytes.length, (offset) => {
    offsets.push(offset)
    return phone.call<IssueAttachmentChunk>(methods.read, { ...read, offset })
  })
  expect(offsets).toEqual(
    bytes.length > ISSUE_ATTACHMENT_CHUNK_BYTES ? [0, ISSUE_ATTACHMENT_CHUNK_BYTES] : [0]
  )
  expect(Buffer.from(returned).equals(bytes)).toBe(true)
  return read
}

it('returns scratch attachment bytes only for the authenticated owner and exact issue', async () => {
  const original = await withPairedIssuesOwner('initial', async (owner) => {
    const phone = pairMobileClient({ pairingUrl: owner.pairingUrl })
    try {
      const status = requirePairedStatus(await phone.request('status.get'), owner.runtimeId)
      expect(status.capabilities).toContain(ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY)
      await assertStoredDevice(owner.profile, owner.deviceId)
      const bytes = Buffer.alloc(ISSUE_ATTACHMENT_CHUNK_BYTES + 18, 'a')
      bytes.write('\noriginal fixture\n', ISSUE_ATTACHMENT_CHUNK_BYTES)
      const read = await attachAndRead(phone, 'Original owner notes', bytes)
      const sibling = await createIssue(phone, TARGET, 'Sibling issue')
      const outside = await createIssue(phone, OUTSIDE_TARGET, 'Issue in another folder')
      for (const wrong of [sibling, outside]) {
        expectNoBytes(
          await phone.request(methods.read, { ...read, ...wrong }),
          'not_found',
          owner.runtimeId
        )
      }
      owner.checkpoint('paired')
      return { runtimeId: owner.runtimeId, deviceId: owner.deviceId, offer: owner.offer, read }
    } finally {
      phone.dispose()
    }
  })

  await withPairedIssuesOwner('replacement', async (owner) => {
    expect(owner.runtimeId).not.toBe(original.runtimeId)
    expect(owner.deviceId).not.toBe(original.deviceId)
    const phone = pairMobileClient({ pairingUrl: owner.pairingUrl })
    try {
      const status = requirePairedStatus(await phone.request('status.get'), owner.runtimeId)
      expect(status.capabilities).toContain(ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY)
      await assertStoredDevice(owner.profile, owner.deviceId)
      const read = await attachAndRead(
        phone,
        'Replacement owner notes',
        Buffer.from('Other owner fixture\n')
      )
      expectNoBytes(await phone.request(methods.read, original.read), 'not_found', owner.runtimeId)

      const connection = pairedRuntimeConnectionFromOffer(owner.offer)
      const foreignCredential = pairedRuntimeConnectionFromOffer(original.offer).credential
      await expect(
        sendRemoteRuntimeRequest(
          { ...connection, credential: foreignCredential },
          methods.read,
          read,
          15_000
        )
      ).rejects.toMatchObject({ code: 'unauthorized' })

      const environment = {
        id: 'scratch-environment',
        name: 'Scratch replacement',
        runtimeId: owner.runtimeId,
        createdAt: 1,
        updatedAt: 2,
        lastUsedAt: null,
        preferredEndpointId: 'loopback',
        endpoints: [
          {
            id: 'loopback',
            kind: 'websocket' as const,
            label: 'Loopback',
            endpoint: owner.offer.endpoint,
            deviceToken: owner.offer.deviceToken,
            publicKeyB64: owner.offer.publicKeyB64
          }
        ]
      }
      const pinnedCall = { method: methods.read, params: read, timeoutMs: 15_000 }
      const allowed = await sendSupportRoutedCallOnRuntime(
        { environment, connection },
        pinnedCall,
        owner.runtimeId,
        'one-shot'
      )
      expect(allowed.ok && allowed._meta.runtimeId === owner.runtimeId).toBe(true)
      expectNoBytes(
        await sendSupportRoutedCallOnRuntime(
          { environment, connection },
          pinnedCall,
          original.runtimeId,
          'one-shot'
        ),
        'runtime_environment_changed',
        owner.runtimeId
      )
      owner.checkpoint('paired')
      console.log(
        'Verified two stored mobile identities, byte-exact encrypted attachment reads, wrong-issue and wrong-owner not_found, foreign-credential unauthorized, and paired runtime pin refusal.'
      )
    } finally {
      phone.dispose()
    }
  })
})
