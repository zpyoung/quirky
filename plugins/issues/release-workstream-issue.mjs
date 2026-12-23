import assert from 'node:assert/strict'

/** Exercises reading and completing a project issue from a host-verified workstream home. */
export async function checkWorkstreamIssue(invoke, manifest, context, project) {
  const orchestrator = {
    ...context,
    invocation: {
      kind: 'local-cli',
      subject: 'workstream-cli',
      projectKeys: [project],
      source: {
        agent: 'claude',
        session: 'c'.repeat(64),
        workspace: 'folder:quirky.workstreams:folder:checkout'
      }
    }
  }
  const issueCall = (name, input, projectKey = project) =>
    invoke(manifest.contributes.tools, orchestrator, { method: 'call', projectKey, name, input })
  const target = { project }
  const filed = await invoke('create', context, {
    target,
    kind: 'bug',
    title: 'Checkout loses the delivery address',
    description: 'Preserve the address when returning from payment.',
    status: 'todo',
    notDuplicate: true
  })
  assert.equal(filed.ok, true)
  const id = filed.value.issue.id
  const started = await invoke('update', context, {
    target,
    id,
    ifRevision: filed.value.issue.revision,
    status: 'in_progress'
  })
  assert.equal(started.ok, true)
  const fullIssue = await issueCall('show', { id })
  assert.equal(fullIssue.ok, true)
  assert.equal(fullIssue.value.issue.status, 'in_progress')
  assert.equal(
    fullIssue.value.issue.description,
    'Preserve the address when returning from payment.'
  )
  const complete = { id, ifRevision: fullIssue.value.issue.revision, status: 'done' }
  assert.equal((await issueCall('update', complete)).ok, true)
  assert.equal((await issueCall('update', complete)).code, 'conflict')
  const finished = (await issueCall('show', { id })).value
  assert.equal(finished.issue.status, 'done')
  assert.equal(finished.activity.at(-1).actor.tool, 'claude')
  assert.equal(
    finished.activity.at(-1).actor.session.agentSessionId,
    orchestrator.invocation.source.session
  )
  await assert.rejects(issueCall('show', { id }, 'project:other'), /scope_denied/)
}
