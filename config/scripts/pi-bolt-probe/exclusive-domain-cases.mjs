// An area left to specialists: the files show who changed them, whatever tool did it.

import assert from 'node:assert/strict'
import { says, uses } from './delegating-chat.mjs'
import { delegates, task } from './delegation-cases.mjs'
import { change, edits, FILES, MODULES, ownedChat, OWNERS, plans, runs } from './owned-chat.mjs'

const claims = (area) => uses(OWNERS, { action: 'exclusive', area })
const OTHER = 'plugins/pipelines/src/extra.ts'

const claimedCase = {
  title:
    'an area left to specialists fails the work when anything else changes it, a shell command included',
  async run(rig) {
    const chat = await ownedChat(rig, { modules: [...MODULES, 'delegation'], consults: false })
    const [, claimed] = await chat.does(
      plans('Resume a lost launch', change(FILES.pipelines)),
      claims('pipelines')
    )
    assert.match(claimed, /count only when they hold what an edit specialist of yours left/)
    await chat.holds({ 'exclusive:pipelines': 'passed' })

    await chat.does(
      delegates([
        task('edit', 'Repair it', [edits(FILES.pipelines, 'repaired\n'), says('Repaired.')])
      ])
    )
    await chat.holds({ 'exclusive:pipelines': 'passed' })
    const [{ peerOf }] = chat.tasks()
    assert.deepEqual(peerOf.task.proposal.files, [FILES.pipelines])
    // Applied as it is, the patch is the specialist's work and not the lead's.
    const applied = runs(`git apply ${peerOf.task.proposal.patch} && cat ${FILES.pipelines}`)
    assert.match((await chat.does(applied))[0], /repaired/)
    await chat.holds({ 'exclusive:pipelines': 'passed' })

    await chat.does(runs(`echo more >> ${FILES.pipelines}; echo new > ${OTHER}`))
    await chat.holds({ 'exclusive:pipelines': 'ownership_outside_delegation' })
    const { items } = await chat.checklist()
    const { note } = items.find(({ id }) => id === 'ownership:exclusive:pipelines')
    assert.ok(note.includes(FILES.pipelines) && note.includes(OTHER), note)
    await chat.does(runs(`printf 'repaired\\n' > ${FILES.pipelines}; rm ${OTHER}`))
    await chat.holds({ 'exclusive:pipelines': 'passed' })
  }
}

const refusedCase = {
  title: 'an area is not left to specialists where Quirky can’t keep other edits out, and says why',
  async run(rig) {
    const planned = plans('Resume a lost launch', change(FILES.pipelines))
    const asks = async (options, reason) => {
      const chat = await ownedChat(rig, { consults: false, ...options })
      const [, refused] = await chat.does(planned, claims('pipelines'), runs('true'))
      assert.match(refused, /can’t keep other edits out of Pipelines here: /)
      assert.match(refused, reason)
      assert.deepEqual(await chat.items(), {})
    }
    await asks({}, /Delegation has to be on for it/)
    await asks(
      { modules: [...MODULES, 'delegation'], worktree: false },
      /not the top folder of a Git checkout/
    )
  }
}

export const exclusiveDomainCases = [claimedCase, refusedCase]
