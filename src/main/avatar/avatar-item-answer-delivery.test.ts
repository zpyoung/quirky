import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatInboxBatchEnvelope } from '../../shared/avatar/avatar-envelopes'
import type { InboxBatch, InboxItem } from '../../shared/avatar/avatar-types'
import { AvatarDatabase } from './avatar-database'
import { watchAvatarItemAnswers } from './avatar-item-answer-delivery'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { createAvatarStores, type AvatarStores } from './avatar-stores'

// the workstream's own question and source from the reported round
const WORKSTREAM_QUESTION =
  'The Feature pipeline would not start on this workstream: it failed validating the two attached worktrees, and no run was created. How should labels be built? Note on one-off runs: you approve each design step, and the service Implement gate runs pnpm test, which the service has no setup for (it uses uv run pytest), so it would likely stick there.'
const WORKSTREAM_SOURCE_ID =
  'plugin-approval:local:quirky.workstreams:project%3Agithub%3Azpyoung%2Fworkday-digest-service:dec_c1bd19a03f'
const RECOMMENDED_LABEL =
  'Recommended: no pipeline. One agent per repo, another reviews both PRs, merge service first, restart digest'

function item(
  overrides: Partial<InboxItem> & Pick<InboxItem, 'id' | 'kind' | 'source'>
): InboxItem {
  return {
    hostId: AVATAR_LOCAL_HOST_ID,
    remoteItemId: null,
    originalText: WORKSTREAM_QUESTION,
    floor: 'scope-change',
    blocked: true,
    informational: false,
    holdKey: overrides.source.id,
    directNotice: null,
    summary: null,
    deadlineAt: 0,
    state: 'resolved',
    batchId: null,
    settledBy: null,
    createdAt: 0,
    updatedAt: 0,
    resolution: { by: 'you', reason: 'answered', answerLabel: RECOMMENDED_LABEL, at: 0 },
    ...overrides
  }
}

describe('item answers delivered to the avatar', () => {
  let directory: string
  let database: AvatarDatabase
  let stores: AvatarStores
  let woken: InboxBatch[]
  let stop: () => void

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'avatar-item-answer-'))
    database = new AvatarDatabase(directory)
    stores = createAvatarStores(database)
    woken = []
    stop = watchAvatarItemAnswers({
      stores,
      canDeliver: () => true,
      serialized: (task) => task(),
      steerUserActions: async () => false,
      wake: (batch) => {
        woken.push(batch)
        return true
      },
      warn: () => {},
      now: () => 1_798_070_234_596
    })
  })
  afterEach(() => {
    stop()
    database.close()
    rmSync(directory, { recursive: true, force: true })
  })

  async function answer(itemId: string, optionId: string): Promise<InboxBatch> {
    stores.log.append({
      kind: 'user-acted',
      target: null,
      body: { method: 'needsYou.answer', itemId, answer: { optionId } }
    })
    await expect.poll(() => woken.length).toBe(1)
    const [batch] = woken
    if (!batch) {
      throw new Error('The answer never woke the avatar')
    }
    return batch
  }

  it("tells the avatar a workstream's decision already reached the workstream", async () => {
    stores.inbox.save(
      item({
        id: 'itm_01MAJNC6V89W7VSYNSAJBR0GWQ',
        kind: 'workstream-decision',
        source: { kind: 'plugin-choice', id: WORKSTREAM_SOURCE_ID }
      })
    )

    const batch = await answer('itm_01MAJNC6V89W7VSYNSAJBR0GWQ', 'no-pipeline')

    expect(batch.userActions[0]?.body).toMatchObject({
      method: 'avatar.answer',
      answer: { optionId: 'no-pipeline' },
      source: { kind: 'plugin-choice', id: WORKSTREAM_SOURCE_ID },
      answerLabel: RECOMMENDED_LABEL,
      sourceHasAnswer: true
    })
    expect(formatInboxBatchEnvelope(batch)).toContain('"sourceHasAnswer":true')
  })

  it('leaves the follow-up to the avatar when the user answers a reopened item', async () => {
    stores.inbox.save(
      item({
        id: 'itm_reopened',
        kind: 'reopened',
        source: { kind: 'reopened', id: 'itm_settled' },
        answerOptions: [{ id: 'redo', label: 'Do it again' }]
      })
    )

    const batch = await answer('itm_reopened', 'redo')

    expect(batch.userActions[0]?.body).not.toHaveProperty('sourceHasAnswer')
  })
})
