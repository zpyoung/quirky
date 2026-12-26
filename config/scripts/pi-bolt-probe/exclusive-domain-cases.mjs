// An area left to specialists: the files show who changed them, whatever tool did it.

import assert from 'node:assert/strict'
import { says, uses } from './delegating-chat.mjs'
import { delegates, task } from './delegation-cases.mjs'
import {
  append,
  change,
  edits,
  FILES,
  MODULES,
  ownedChat,
  OWNERS,
  plans,
  runs
} from './owned-chat.mjs'

const claims = (area) => uses(OWNERS, { action: 'exclusive', area })
const OTHER = 'plugins/pipelines/src/extra.ts'
const withSpecialists = { modules: [...MODULES, 'delegation'], consults: false }
const PLANNED = plans('Resume a lost launch', change(FILES.pipelines))
const undoes = (file) => runs(`git checkout -q -- ${file}`)

const claimedCase = {
  title:
    'an area left to specialists fails the work when anything else changes it, a shell command included',
  async run(rig) {
    const chat = await ownedChat(rig, withSpecialists)
    const [, claimed] = await chat.does(PLANNED, claims('pipelines'))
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

/** A specialist changes one word, and the lead applies its patch. */
async function specialistSwaps(chat, oldText, newText) {
  const swap = uses('edit', { path: OTHER, edits: [{ oldText, newText }] })
  await chat.does(delegates([task('edit', `Say ${newText}`, [swap, says('Done.')])]))
  const { proposal } = chat
    .tasks()
    .map(({ peerOf }) => peerOf.task)
    .find(({ title }) => title === `Say ${newText}`)
  assert.deepEqual(proposal.files, [OTHER])
  const [applied] = await chat.does(runs(`git apply ${proposal.patch} && cat ${OTHER}`))
  assert.ok(applied.includes(newText), applied)
}

const mixedCase = {
  title:
    'a specialist who edits a file with another change in it doesn’t make that change count, and edits on top of each other do',
  async run(rig) {
    const chat = await ownedChat(rig, {
      ...withSpecialists,
      moreFiles: { [OTHER]: 'first\nsecond\n' }
    })
    await chat.does(PLANNED, claims('pipelines'), runs(`echo mine >> ${OTHER}`))
    await chat.holds({ 'exclusive:pipelines': 'ownership_outside_delegation' })
    await specialistSwaps(chat, 'first', 'third')
    assert.deepEqual(await chat.heldNow(), {
      'exclusive:pipelines': 'ownership_outside_delegation'
    })

    await chat.does(undoes(OTHER))
    await chat.holds({ 'exclusive:pipelines': 'passed' })
    await specialistSwaps(chat, 'first', 'fourth')
    await specialistSwaps(chat, 'second', 'fifth')
    assert.deepEqual(await chat.heldNow(), { 'exclusive:pipelines': 'passed' })
  }
}

const closedCase = {
  title: 'an area stays left to specialists when the agent closes its change, until a person does',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig, withSpecialists)
    await chat.does(PLANNED, claims('pipelines'), append(FILES.pipelines))
    await chat.holds({ 'exclusive:pipelines': 'ownership_outside_delegation' })
    const first = await chat.review()
    // Any program on this computer can make this call, the agent's shell too.
    await plugins.call('ownership_close', { changeId: first.changeId })
    await chat.does(undoes(FILES.pipelines))
    await chat.holds({ 'exclusive:pipelines': 'passed' })
    await chat.does(append(FILES.pipelines))
    await chat.holds({ 'exclusive:pipelines': 'ownership_outside_delegation' })
    const second = await chat.review()
    assert.notEqual(second.changeId, first.changeId)

    await plugins.act({ action: 'change.close', changeId: second.changeId })
    await chat.does(append(FILES.pipelines))
    await chat.holds({})
  }
}

const refusedCase = {
  title: 'an area is not left to specialists where Quirky can’t keep other edits out, and says why',
  async run(rig) {
    const asks = async (options, reason) => {
      const chat = await ownedChat(rig, { consults: false, ...options })
      const [, refused] = await chat.does(PLANNED, claims('pipelines'), runs('true'))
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

export const exclusiveDomainCases = [claimedCase, mixedCase, closedCase, refusedCase]
