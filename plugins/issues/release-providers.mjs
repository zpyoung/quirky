import assert from 'node:assert/strict'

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
      send: async ({ pluginKey, name, input, projectKey }) => {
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
