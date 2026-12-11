import { expect, it } from 'vitest'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'

const owner = 'desktop-device'
const otherOwner = 'other-device'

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
