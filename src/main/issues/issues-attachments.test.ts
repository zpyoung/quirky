import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { expect, it, vi } from 'vitest'
import {
  ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS,
  ISSUE_ATTACHMENT_MAX_BYTES,
  ISSUE_ATTACHMENT_MAX_PER_ISSUE
} from '../../shared/issues/issue-attachments'
import { ISSUES_ATTACHMENT_RPC_METHOD as methods } from '../../shared/rpc-contract/issues-params'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcResponse } from '../runtime/rpc/core'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { ISSUE_ATTACHMENT_METHODS } from '../runtime/rpc/methods/issue-attachments'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'

const owner = 'desktop-device'
const otherOwner = 'other-device'

function attachmentRpc(service: IssuesService) {
  const runtime = new QuirkyRuntimeService()
  vi.spyOn(runtime, 'requireIssuesService').mockReturnValue(service)
  const rpc = new RpcDispatcher({ runtime, methods: ISSUE_ATTACHMENT_METHODS })
  return (method: string, params: unknown, pairedDeviceId = owner) =>
    rpc.dispatch(
      { id: 'fixture', authToken: 'fixture', method, params },
      { pairedDeviceId, clientKind: 'runtime', callerScope: { kind: 'runtime-paired', grants: [] } }
    )
}

function issuedAttachmentId(reply: RpcResponse): string {
  if (!reply.ok) {
    throw new Error(`Expected attachment staging to succeed, got ${reply.error.code}`)
  }
  const file = reply.result
  if (!file || typeof file !== 'object' || !('id' in file) || typeof file.id !== 'string') {
    throw new Error('Expected a staged attachment ID')
  }
  return file.id
}

it('creates an issue and its staged attachments atomically and reads contiguous bytes', async () => {
  const db = new IssueStore({ profileDirectory: ':memory:' })
  try {
    const service = new IssuesService({ db, catalog: fixtureCatalog })
    const file = await service.beginAttachment(
      { target: QUIRKY_TARGET, name: 'evidence.png', byteLength: 4 },
      owner
    )
    const upload = { attachmentId: file.id, offset: 0, contentBase64: 'YWI=' }
    const input = {
      target: QUIRKY_TARGET,
      kind: 'bug',
      title: 'Preview does not open',
      attachmentIds: [file.id]
    } as const
    const createInput = { ...input, attachmentIds: [...input.attachmentIds] }

    expect(() => service.appendAttachment(upload, otherOwner)).toThrow(
      'upload is no longer available'
    )
    service.appendAttachment(upload, owner)
    await expect(service.create(createInput, HUMAN, owner)).rejects.toThrow('upload is incomplete')
    expect((await service.list({ target: QUIRKY_TARGET })).issues).toEqual([])

    service.appendAttachment({ ...upload, offset: 2, contentBase64: 'Y2Q=' }, owner)
    const result = await service.create(createInput, HUMAN, owner)
    if (result.kind !== 'created') {
      throw new Error('Expected the complete upload to be committed with the issue')
    }
    const ref = { target: QUIRKY_TARGET, id: result.issue.id }
    expect((await service.get(ref)).attachments).toEqual([file])
    expect(await service.readAttachment({ ...ref, attachmentId: file.id, offset: 0 })).toEqual({
      contentBase64: 'YWI=',
      nextOffset: 2
    })
    expect(await service.readAttachment({ ...ref, attachmentId: file.id, offset: 2 })).toEqual({
      contentBase64: 'Y2Q=',
      nextOffset: null
    })
    expect(() => service.appendAttachment(upload, owner)).toThrow('upload is no longer available')

    await service.removeAttachment({ ...ref, attachmentId: file.id })
    expect((await service.get(ref)).attachments).toBeUndefined()
    await expect(
      service.readAttachment({ ...ref, attachmentId: file.id, offset: 0 })
    ).rejects.toThrow('attachment was not found')
  } finally {
    db.close()
  }
})

it('leaves a nonempty upload intact when it is attached to the wrong project', async () => {
  const db = new IssueStore({ profileDirectory: ':memory:' })
  try {
    const service = new IssuesService({ db, catalog: fixtureCatalog })
    const file = await service.beginAttachment(
      { target: QUIRKY_TARGET, name: 'notes.txt', byteLength: 1 },
      owner
    )
    service.appendAttachment({ attachmentId: file.id, offset: 0, contentBase64: 'YQ==' }, owner)
    const target = { project: 'project:p-mobile' }
    const filing = await service.create({ target, kind: 'task', title: 'Work on mobile' }, HUMAN)
    if (filing.kind !== 'created') {
      throw new Error('Expected an existing issue in the other project')
    }
    await expect(
      service.attachFiles({ target, id: filing.issue.id, attachmentIds: [file.id] }, owner)
    ).rejects.toThrow('different project')
    expect((await service.get({ target, id: filing.issue.id })).attachments).toBeUndefined()
    const result = await service.create(
      {
        target: QUIRKY_TARGET,
        kind: 'task',
        title: 'Keep notes in their own project',
        attachmentIds: [file.id]
      },
      HUMAN,
      owner
    )
    if (result.kind !== 'created') {
      throw new Error('Expected the rejected attachment to remain available to its own project')
    }
    expect((await service.get({ target: QUIRKY_TARGET, id: result.issue.id })).attachments).toEqual(
      [file]
    )
  } finally {
    db.close()
  }
})

it('binds uploads to the paired principal and reads only from the exact issue and folder', async () => {
  const db = new IssueStore({ profileDirectory: ':memory:' })
  try {
    const service = new IssuesService({ db, catalog: fixtureCatalog })
    const call = attachmentRpc(service)

    const target = { workspace: 'folder:f-notes' }
    const attachmentId = issuedAttachmentId(
      await call(methods.start, { target, name: 'notes.txt', byteLength: 1 })
    )
    const upload = { attachmentId, offset: 0, contentBase64: 'YQ==' }
    const primary = await service.create({ target, kind: 'task', title: 'Read notes' }, HUMAN)
    const sibling = await service.create({ target, kind: 'task', title: 'Sort papers' }, HUMAN)
    if (primary.kind !== 'created' || sibling.kind !== 'created') {
      throw new Error('Expected two issues in the same folder')
    }
    const ref = { target, id: primary.issue.id }
    const commit = { ...ref, attachmentIds: [attachmentId] }
    const read = { ...ref, attachmentId, offset: 0 }
    const unavailable = { ok: false, error: { code: 'not_found' } }

    await expect(call(methods.append, upload, otherOwner)).resolves.toMatchObject(unavailable)
    await expect(call(methods.append, upload)).resolves.toMatchObject({ ok: true })
    await expect(call(methods.commit, commit, otherOwner)).resolves.toMatchObject(unavailable)
    await expect(call(methods.commit, commit)).resolves.toMatchObject({ ok: true })

    for (const wrongRef of [
      { ...read, target: QUIRKY_TARGET },
      { ...read, id: sibling.issue.id },
      { ...read, id: 'STALE-999999' }
    ]) {
      await expect(call(methods.read, wrongRef)).resolves.toMatchObject(unavailable)
    }
    await expect(call(methods.read, read)).resolves.toMatchObject({
      ok: true,
      result: { contentBase64: 'YQ==', nextOffset: null }
    })
  } finally {
    db.close()
  }
})

it('rejects over-limit file lengths and chunks at RPC admission and caps attachments per issue', async () => {
  const db = new IssueStore({ profileDirectory: ':memory:' })
  try {
    const service = new IssuesService({ db, catalog: fixtureCatalog })
    const call = attachmentRpc(service)
    const input = {
      target: QUIRKY_TARGET,
      name: 'bounded.txt',
      byteLength: ISSUE_ATTACHMENT_MAX_BYTES
    }
    const invalid = { ok: false, error: { code: 'invalid_argument' } }
    await expect(
      call(methods.start, { ...input, byteLength: ISSUE_ATTACHMENT_MAX_BYTES + 1 })
    ).resolves.toMatchObject(invalid)
    const attachmentId = issuedAttachmentId(await call(methods.start, input))
    await expect(
      call(methods.append, {
        attachmentId,
        offset: 0,
        contentBase64: 'AAAA'.repeat(ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS / 4 + 1)
      })
    ).resolves.toMatchObject(invalid)
    await expect(
      call(methods.append, { attachmentId, offset: 0, contentBase64: 'YQ==' })
    ).resolves.toMatchObject({ ok: true })

    const files: string[] = []
    for (let index = 0; index < ISSUE_ATTACHMENT_MAX_PER_ISSUE; index++) {
      files.push((await service.beginAttachment({ ...input, byteLength: 0 }, owner)).id)
    }
    const issue = await service.create(
      { target: QUIRKY_TARGET, kind: 'task', title: 'Bounded notes', attachmentIds: files },
      HUMAN,
      owner
    )
    if (issue.kind !== 'created') {
      throw new Error('Expected the issue to accept exactly the attachment count limit')
    }
    const ref = { target: QUIRKY_TARGET, id: issue.issue.id }
    const extra = await service.beginAttachment({ ...input, byteLength: 0 }, owner)
    await expect(
      call(methods.commit, { ...ref, attachmentIds: [extra.id] })
    ).resolves.toMatchObject(invalid)
    expect((await service.get(ref)).attachments?.map(({ id }) => id).sort()).toEqual(files.sort())
  } finally {
    db.close()
  }
})
