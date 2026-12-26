import assert from 'node:assert/strict'
import { append, change, edits, FILES, ownedChat, plans, runs, status } from './owned-chat.mjs'
import { OWNERSHIP } from './running-ownership.mjs'
import { PLUGIN_WORKSPACES } from './running-plugin-service.mjs'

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

const unreadCase = {
  title:
    'work whose owners were never looked up is held while that takes long, when it fails, and then for its owner',
  async run(rig) {
    const { service } = rig.plugins
    const chat = await ownedChat(rig, { enforced })
    const { invokeCommand } = service
    const answer = Promise.withResolvers()
    service.invokeCommand = (...call) =>
      call[2]?.name === 'ownership_check' ? answer.promise : invokeCommand(...call)
    await chat.does(append(FILES.pipelines))
    await chat.holds({ '*': 'ownership_being_read' })
    answer.reject(new Error('The worker stopped'))
    await chat.holds({ '*': 'ownership_unreadable' })
    service.invokeCommand = invokeCommand
    await chat.holds({ pipelines: 'ownership_waiting' }, 90_000)
    await chat.asksOnly('Pipelines')
  }
}

const releasedCase = {
  title:
    'nothing stays held in the chat after the edit is undone, the grant is taken back or the module is off',
  async run(rig) {
    const { plugins } = rig
    const chat = await ownedChat(rig, { enforced })
    const isReleased = async (limitMs) => {
      await chat.holds({}, limitMs)
      assert.deepEqual((await chat.checklist()).items, [])
    }
    await chat.does(append(FILES.pipelines))
    await chat.holds({ pipelines: 'ownership_waiting' })
    await chat.does(runs(`git checkout -q -- ${FILES.pipelines}`))
    await isReleased()

    await chat.does(append(FILES.pipelines))
    await chat.holds({ pipelines: 'ownership_waiting' })
    await plugins.setGrants(OWNERSHIP, [])
    await chat.does(runs('true'))
    await isReleased()
    await plugins.setGrants(OWNERSHIP, [PLUGIN_WORKSPACES['git-worktree'].grant])
    await chat.does(runs('true'))
    await chat.holds({ pipelines: 'ownership_waiting' })

    // Nobody writes to this chat again.
    await chat.decide('extension', { modules: ['check-plan'], allowUntested: true })
    await isReleased(90_000)
  }
}

const grantedLaterCase = {
  title: 'work from before the plugin was granted needs its decision too',
  async run(rig) {
    const chat = await ownedChat(rig, { enforced, grants: [] })
    await chat.does(edits(FILES.pipelines))
    assert.deepEqual(await chat.items(), {})
    await rig.plugins.setGrants(OWNERSHIP, [PLUGIN_WORKSPACES['git-worktree'].grant])
    await chat.does(runs('true'))
    await chat.holds({ pipelines: 'ownership_waiting' })
    await chat.asksOnly('Pipelines')
  }
}

export const ownershipDecisionCases = [
  revisionCase,
  silenceCase,
  objectionCase,
  selfReviewCase,
  backgroundCase,
  unreadCase,
  releasedCase,
  grantedLaterCase
]
