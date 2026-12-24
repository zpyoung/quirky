import assert from 'node:assert/strict'

/** Files new work through the avatar after the tracker matches it to a finished issue. */
export async function checkDuplicateOverride(invoke, write, context, target) {
  const pandoList = (
    await invoke('create', context, { target, kind: 'task', title: 'Show PR status in pando list' })
  ).value.issue
  const closed = await invoke('update', context, { target, id: pandoList.id, status: 'done' })
  assert.equal(closed.value.issue.status, 'done')
  const pandoRecap = { kind: 'task', title: 'Show PR status in pando recap' }
  const flagged = await write('create', pandoRecap)
  assert.equal(flagged.value.kind, 'duplicates')
  assert.deepEqual(
    flagged.value.matches.map((match) => [match.issue.id, match.possibleRegression]),
    [[pandoList.id, true]]
  )
  const filedAnyway = await write('create', { ...pandoRecap, notDuplicate: true })
  assert.equal(filedAnyway.ok, true, JSON.stringify(filedAnyway))
  const detail = (await invoke('show', context, { target, id: filedAnyway.value.issue.id })).value
  assert.equal(detail.issue.title, pandoRecap.title)
  assert.ok(
    detail.issue.relations.some(
      (relation) => relation.kind === 'related' && relation.otherId === pandoList.id
    )
  )
}
