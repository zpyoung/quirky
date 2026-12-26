import assert from 'node:assert/strict'
import { change, edits, FILES, ownedChat, plans, runs, status } from './owned-chat.mjs'

const append = (file) => runs(`echo more >> ${file}`)
const enforced = ['pipelines']

const revisionCase = {
  title:
    'an approval holds only for the files it was given for, and a shell edit asks again and finds new owners',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig, { enforced: ['pipelines', 'workstreams'] })
    await chat.does(plans('Resume a lost launch', change(FILES.pipelines)))
    await chat.asksOnly('Pipelines')
    await chat.answer('pipelines', { outcome: 'approve' })
    // An agreed plan says nothing about the files that came of it.
    await chat.does(append(FILES.pipelines))
    await chat.holds({ pipelines: 'ownership_waiting' })
    await chat.asksOnly('Pipelines', 'Pipelines')
    await chat.answer('pipelines', { outcome: 'approve' })
    await chat.does(status)
    await chat.holds({ pipelines: 'passed' })

    const together = plugins.ownersMeet(2)
    await chat.does(append(FILES.pipelines), append(FILES.workstreams))
    await chat.holds({ pipelines: 'ownership_waiting', workstreams: 'ownership_waiting' })
    await chat.asksOnly('Pipelines', 'Pipelines', 'Pipelines', 'Workstreams')
    assert.ok(await together, 'one owner waited for the other')
  }
}

const silenceCase = {
  title: 'silence holds the work, then goes to a person, whose decision ends it',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig, { enforced })
    await chat.does(edits(FILES.pipelines))
    await chat.holds({ pipelines: 'ownership_waiting' })
    const { changeId } = await chat.review()
    plugins.setAhead(31)
    await plugins.follow(changeId)
    await chat.does(status)
    await chat.holds({ pipelines: 'ownership_waiting' })
    await chat.says('Pipelines (review required): a person was asked')
    const { consultations } = await plugins.follow(changeId)
    const [{ decisionId, answerBy }] = consultations
    assert.equal(answerBy, 'owner')
    plugins.setAhead(32 + 24 * 60)
    await plugins.follow(changeId)
    await chat.does(status)
    await chat.holds({ pipelines: 'ownership_waiting' })
    await chat.says('a person hasn’t answered in time, which approves nothing')
    await chat.answerAsPerson(decisionId, { optionId: 'approve' })
    await plugins.follow(changeId)
    await chat.does(status)
    await chat.holds({ pipelines: 'passed' })
    await chat.asksOnly('Pipelines')
  }
}

const objectionCase = {
  title:
    'an objection fails the work and reaches the agent, and goes to a person if the agent leaves it',
  async run(rig) {
    const chat = await ownedChat(rig, { enforced })
    await chat.does(edits(FILES.pipelines))
    await chat.holds({ pipelines: 'ownership_waiting' })
    const note = 'This launches twice.'
    await chat.answer('pipelines', { outcome: 'challenge', note })
    const [seen] = await chat.does(status)
    assert.match(seen, /needs a decision .*: its owner objected/)
    await chat.says('Pipelines (review required): a person was asked')
    await chat.holds({ pipelines: 'ownership_waiting' })
    const { domains } = await chat.review()
    assert.equal(domains[0].consultation.answerBy, 'owner')
    await chat.asksOnly('Pipelines')
  }
}

const selfReviewCase = {
  title: 'nobody who works on a change can agree to it for its owner',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig, { enforced })
    const owner = plugins.ownerOf('pipelines', 'repo-1::/project')
    // The agent that speaks for the area took part in the change before it was asked.
    const joined = await plugins.callAs(owner, 'ownership_plan', {
      title: 'Resume a lost launch',
      workspaceId: 'worktree:repo-1::/project',
      changes: [
        {
          id: 'one',
          behavior: null,
          paths: [FILES.pipelines],
          contracts: [],
          newMechanism: null
        }
      ],
      consult: false
    })
    assert.ok(joined.ok, JSON.stringify(joined))
    await chat.does(edits(FILES.pipelines))
    await chat.holds({ pipelines: 'ownership_waiting' })
    const answered = await chat.answer('pipelines', { outcome: 'approve' })
    assert.equal(answered.code, 'self_review')
    const anonymous = await chat.answer('pipelines', { outcome: 'approve' }, null)
    assert.equal(anonymous.code, 'identity_required')
    await chat.does(status)
    await chat.holds({ pipelines: 'ownership_waiting' })
  }
}

const backgroundCase = {
  title: 'a program that writes after the agent stopped is found without another message',
  async run(rig) {
    const chat = await ownedChat(rig, { enforced: ['workstreams'] })
    await chat.does(
      runs(`(sleep 6; echo more >> ${FILES.workstreams}) > /dev/null 2>&1 & echo started`)
    )
    assert.deepEqual(await chat.items(), {})
    await chat.holds({ workstreams: 'ownership_waiting' }, 90_000)
    await chat.asksOnly('Workstreams')
  }
}

export const ownershipDecisionCases = [
  revisionCase,
  silenceCase,
  objectionCase,
  selfReviewCase,
  backgroundCase
]
