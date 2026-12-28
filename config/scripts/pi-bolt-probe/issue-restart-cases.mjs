// An issue is handed to an agent, the app stops before it hears that the agent started, and the agent's
// change turns out to touch a contract nobody planned. The four plugins run as they are released.

import assert from 'node:assert/strict'
import { change, FILES, ownedChat, plans, runs, status } from './owned-chat.mjs'
import { withOwnership } from './running-ownership.mjs'
import { PLUGIN_WORKSPACES } from './running-plugin-service.mjs'

const PLUGINS = ['ownership', 'workstreams', 'pipelines', 'issues']
const PIPELINE = 'recovery-check'
const { id: WORKSPACE, grant: PROJECT } = PLUGIN_WORKSPACES['git-worktree']
const ENFORCED = ['issues', 'pipelines', 'workstreams']

async function pipelines(plugins, name, input) {
  const call = { method: 'call', projectKey: PROJECT, name, input }
  const answer = await plugins.inPanel('quirky.pipelines', 'tools.dispatch', call)
  assert.ok(answer.ok, JSON.stringify(answer))
  return answer.value
}

/** Files an issue and reviews its start in a pipeline. `approve` is also what Check outcome sends. */
async function reviewedStart(plugins) {
  const issues = async (name, input = {}) => {
    const asked = { projectKey: PROJECT, name, input }
    const answer = await plugins.inPanel('quirky.issues', 'panel.action', asked)
    assert.ok(answer.ok, JSON.stringify(answer))
    return answer.value
  }
  await plugins.inPanel('quirky.pipelines', 'panel.action', {
    projectKey: PROJECT,
    action: 'definition.create',
    payload: { id: PIPELINE, name: 'Recovery check', starter: 'blank' }
  })
  const { items } = await issues('pipeline.list')
  const { id, revision, digest } = items.find((item) => item.id === PIPELINE)
  const filed = await plugins.inPanel('quirky.issues', 'create', {
    target: { project: PROJECT },
    kind: 'bug',
    status: 'todo',
    title: 'An issue workflow starts twice after a restart'
  })
  const { issue } = filed.value
  const planned = await issues('start.plan', {
    uid: issue.uid,
    revision: issue.revision,
    operationId: 'start-1',
    workspace: WORKSPACE,
    provider: 'quirky.pipelines',
    definition: { id, revision, digest }
  })
  return {
    approve: () => issues('start.approve', { digest: planned.digest }),
    show: async () => (await issues('show', { id: issue.id })).issue
  }
}

const restartCase = {
  title:
    'a restart after a lost reply resumes the one run and the asked owners, and an unplanned contract asks its owner',
  async run(rig) {
    const { host } = rig
    const use = async (plugins) => {
      const chat = await ownedChat(
        { ...rig, plugins },
        { enforced: ENFORCED, hasWorkstream: false }
      )
      const start = await reviewedStart(plugins)
      const started = plugins.loseNextReply()
      const approval = start.approve()
      await Promise.race([
        started,
        approval.then((result) =>
          assert.fail(`Approval returned before launch: ${JSON.stringify(result)}`)
        )
      ])
      const lost = approval.catch(() => 'the app stopped')

      // The agent of that run says what it will change, and its owners hear of it.
      await chat.does(plans('Resume a lost launch', ...ENFORCED.map((area) => change(FILES[area]))))
      await chat.asksOnly('Issues', 'Pipelines', 'Workstreams')
      for (const area of ENFORCED) {
        const constraints = [`Kept by ${area}`]
        await chat.answer(area, { outcome: 'constrain', constraints })
      }

      await chat.restartHost()
      await plugins.restart()
      assert.equal(await lost, 'the app stopped')
      // The host may have started that agent, so nobody says it runs until the same start is read again.
      assert.equal((await start.approve()).reason, 'agent_unconfirmed')
      const [run, ...others] = (await pipelines(plugins, 'runs_list', {})).runs
      assert.deepEqual(others, [])
      const { recovery } = await pipelines(plugins, 'runs_get', { runId: run.runId })
      const [{ id: itemId, version }] = recovery.items
      const lostStart = { runId: run.runId, itemId, version, action: 'reconcile' }
      await pipelines(plugins, 'runs_recover', lostStart)
      assert.equal((await start.approve()).status, 'applied')
      assert.equal((await start.show()).status, 'in_progress')
      assert.equal(plugins.workers.length, 1)
      const [remembered] = await chat.does(status)
      for (const area of ENFORCED) {
        assert.ok(remembered.includes(`Kept by ${area}`), remembered)
      }
      await chat.asksOnly('Issues', 'Pipelines', 'Workstreams')

      // The contract is Pipelines' own, and Issues relies on it.
      await chat.does(runs(`echo more >> ${FILES.receipts}`))
      await chat.holds({ issues: 'ownership_waiting', pipelines: 'ownership_waiting' })
      await chat.asksOnly('Issues', 'Issues', 'Pipelines', 'Pipelines', 'Workstreams')
      const { domains } = await chat.review()
      assert.deepEqual(
        domains
          .toSorted((a, b) => a.domain.localeCompare(b.domain))
          .map(({ domain, items }) => [domain, items.map((item) => [item.class, item.paths])]),
        [
          ['issues', [['contract', [FILES.receipts]]]],
          ['pipelines', [['mechanism', [FILES.receipts]]]]
        ]
      )
      for (const area of ['issues', 'pipelines']) {
        await chat.answer(area, { outcome: 'approve' })
      }
      await chat.does(status)
      await chat.holds({ issues: 'passed', pipelines: 'passed' })
      assert.equal(plugins.workers.length, 1)
      assert.equal((await pipelines(plugins, 'runs_list', {})).runs.length, 1)
    }
    await withOwnership(host, await rig.packAll(PLUGINS), use)
  }
}

export const issueRestartCases = [restartCase]
