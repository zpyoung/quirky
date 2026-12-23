import assert from 'node:assert/strict'

/** Checks provider availability without treating a title-only Workstreams release as compatible. */
export async function checkStartOptions(panel, context, project) {
  for (const off of ['quirky.workstreams', 'quirky.pipelines', 'both', 'neither']) {
    const ownerWithProviders = {
      ...context,
      availability: {
        check: async ({ pluginKey, projectKey, name, version }) => {
          assert.equal(
            version,
            pluginKey === 'quirky.workstreams' && name === 'work.create' ? 2 : 1
          )
          assert.equal(projectKey, project)
          return off === pluginKey || off === 'both'
            ? { available: false, reason: 'not_enabled' }
            : { available: true }
        }
      }
    }
    assert.deepEqual((await panel('start.options', {}, ownerWithProviders)).value, {
      workstreams: ['quirky.workstreams', 'both'].includes(off) ? 'not_enabled' : null,
      pipelines: ['quirky.pipelines', 'both'].includes(off) ? 'not_enabled' : null
    })
    assert.equal((await panel('show', { id: 'QRK-1' }, ownerWithProviders)).value.issue.id, 'QRK-1')
  }
  const olderWorkstreams = {
    ...context,
    availability: {
      check: async ({ version }) =>
        version === 2 ? { available: false, reason: 'incompatible' } : { available: true }
    }
  }
  assert.equal(
    (await panel('start.options', {}, olderWorkstreams)).value.workstreams,
    'incompatible'
  )
}

// Both providers commit once. One loses its reply and the other returns a generic
// failure after commit. Only an operation lookup can recover either receipt.
export function workProviders(context, project) {
  const definition = { id: 'build', revision: 4, digest: '1'.repeat(64) }
  const pipelineRun = { kind: 'pipeline-run', runId: 'run:build-on', scopeId: 'scope:1' }
  const providerResults = new Map()
  const submitted = new Map()
  const calls = []
  const providers = {
    ...context,
    requests: {
      send: async ({ pluginKey, name, input, projectKey, version }) => {
        assert.equal(version, name === 'work.create' ? 2 : 1)
        assert.equal(projectKey, project)
        calls.push(name)
        if (name === 'definitions.list') {
          return {
            available: true,
            result: { items: [{ ...definition, title: 'Build' }], cursor: null }
          }
        }
        const { operationId } = input
        if (name === 'operations.get') {
          return { available: true, result: providerResults.get(operationId) }
        }
        if (pluginKey === 'quirky.pipelines') {
          assert.deepEqual(input.definition, definition)
          if (operationId === 'build-refused') {
            return {
              available: true,
              result: { status: 'refused', operationId, reason: 'Definition changed' }
            }
          }
        }
        assert.equal(input.tracker.namespace, 'quirky.issues')
        assert.equal(input.workspace, 'worktree:t1')
        if (submitted.has(operationId)) {
          assert.deepEqual(input, submitted.get(operationId))
          return {
            available: true,
            result: { status: 'refused', operationId, reason: 'start_failed' }
          }
        }
        submitted.set(operationId, input)
        assert.equal(providerResults.has(operationId), false)
        const reference = name === 'runs.start' ? pipelineRun : `run:${operationId}`
        providerResults.set(operationId, { status: 'committed', operationId, reference })
        if (name === 'runs.start') {
          return {
            available: true,
            result: { status: 'refused', operationId, reason: 'start_failed' }
          }
        }
        throw new Error('reply lost')
      }
    }
  }
  const disabled = {
    ...context,
    requests: { send: async () => ({ available: false, reason: 'not_enabled' }) }
  }
  return { definition, pipelineRun, providerResults, submitted, calls, providers, disabled }
}
