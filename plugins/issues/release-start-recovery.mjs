import assert from 'node:assert/strict'

export async function checkStartRecovery({
  invoke,
  panel,
  planStart,
  providers,
  context,
  target,
  pipelineRun
}) {
  for (const provider of ['quirky.pipelines', 'quirky.workstreams']) {
    const outcomes = ['refused', 'committed', 'legacy', 'throws']
    if (provider === 'quirky.pipelines') {
      outcomes.push('unavailable')
    }
    for (const outcome of outcomes) {
      const issue = (
        await invoke('create', context, {
          target,
          kind: 'bug',
          title: `Recover failed ${provider} ${outcome}`,
          status: 'todo'
        })
      ).value.issue
      const operationId = `recover-${provider}-${outcome}`
      const approval = await planStart(operationId, issue, provider)
      const attempts = []
      let receipt = null
      const reference = provider === 'quirky.pipelines' ? pipelineRun : `workstream:${operationId}`
      const recovering = {
        ...providers,
        requests: {
          send: async ({ name, input, pluginKey }) => {
            assert.equal(pluginKey, provider)
            assert.equal(input.operationId, operationId)
            if (name === 'operations.get') {
              assert.notEqual(outcome, 'unavailable')
              return { available: true, result: receipt ?? { status: 'missing', operationId } }
            }
            assert.equal(name, provider === 'quirky.pipelines' ? 'runs.start' : 'work.create')
            attempts.push(input)
            if (attempts.length === 1) {
              if (outcome === 'unavailable') {
                return {
                  available: true,
                  result: { status: 'refused', operationId, reason: 'not_enabled' }
                }
              }
              if (provider === 'quirky.workstreams') {
                throw new Error('work.create failed before saving its receipt')
              }
              return {
                available: true,
                result: { status: 'refused', operationId, reason: 'start_failed' }
              }
            }
            assert.deepEqual(input, attempts[0])
            if (outcome === 'throws' && attempts.length === 2) {
              throw new Error('provider disconnected')
            }
            const result =
              outcome === 'committed'
                ? {
                    status: 'committed',
                    operationId,
                    reference,
                    ...(provider === 'quirky.pipelines' ? { launch: { state: 'confirmed' } } : {})
                  }
                : {
                    status: 'refused',
                    operationId,
                    ...(provider === 'quirky.pipelines' ? { reason: 'approval_expired' } : {})
                  }
            if (outcome !== 'legacy') {
              receipt = result
            }
            return { available: true, result }
          }
        },
        contracts: { sessions: 1, 'sessions.directory': 1 },
        sessions: {
          list: async () => ({
            sessions: [
              {
                sessionId: 'open-1',
                workspaceId: 'worktree:t1',
                agent: 'claude',
                unavailable: null
              }
            ]
          }),
          send: async () => ({ status: 'sent' })
        }
      }
      const plainStart = () =>
        panel(
          'agent.start',
          {
            uid: issue.uid,
            revision: issue.revision,
            operationId: `plain-${provider}-${outcome}`,
            mode: 'session',
            sessionId: 'open-1',
            prompt: 'Fix it'
          },
          recovering
        )
      const first = await invoke('start.approve', recovering, approval)
      if (outcome === 'unavailable') {
        assert.equal(first.value.status, 'refused')
        // a Pipelines receipt passes on why Workstreams could not take the request.
        assert.equal(
          first.value.reason,
          provider === 'quirky.pipelines' ? 'workstreams_required' : 'not_enabled'
        )
        assert.equal((await invoke('start.approve', recovering, approval)).value.status, 'refused')
        assert.equal((await plainStart()).value.status, 'applied')
        assert.equal(attempts.length, 1)
        continue
      }
      assert.equal(first.value.status, 'uncertain')
      const held = (await plainStart()).value
      assert.equal(held.code, 'start_in_progress')
      assert.equal(
        held.reason,
        provider === 'quirky.pipelines'
          ? "The last start of this issue isn't confirmed yet. Press Check outcome in Reviews. If it still can't tell, check Agent sessions or stop the run in Pipelines."
          : "The last start of this issue isn't confirmed yet. Press Check outcome in Reviews. If it still can't tell, press it again in 10 minutes, once the start approval runs out."
      )
      const rechecked = await invoke('start.approve', recovering, approval)
      if (outcome === 'refused') {
        assert.equal(rechecked.value.status, 'refused')
        assert.equal((await plainStart()).value.status, 'applied')
      } else if (outcome === 'committed') {
        assert.equal(rechecked.value.status, 'applied')
        assert.equal((await plainStart()).value.code, 'conflict')
        const linked = await invoke('show', context, { target, id: issue.id })
        assert.deepEqual(linked.value.issue.linkedWork, [
          { kind: 'external', provider, reference: rechecked.value.reference }
        ])
        assert.equal(
          rechecked.value.reference,
          provider === 'quirky.pipelines' ? JSON.stringify(reference) : reference
        )
        assert.deepEqual(await invoke('start.approve', recovering, approval), rechecked)
      } else {
        assert.equal(rechecked.value.status, 'uncertain')
        assert.equal((await plainStart()).value.code, 'start_in_progress')
        if (outcome === 'throws') {
          assert.equal(
            (await invoke('start.approve', recovering, approval)).value.status,
            'refused'
          )
          assert.equal((await plainStart()).value.status, 'applied')
        }
      }
      assert.equal(attempts.length, outcome === 'throws' ? 3 : 2)
    }
  }
}
