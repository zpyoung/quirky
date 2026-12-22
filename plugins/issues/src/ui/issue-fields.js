/** The comparable text of an editable field, as the server last reported it. */
export function fieldText(issue, field) {
  if (field === 'labels') {
    return issue.labels
      .map((label) => label.name)
      .sort()
      .join(', ')
  }
  if (field === 'location') {
    return issue.location
      ? [issue.location.path, issue.location.line].filter(Boolean).join(':')
      : ''
  }
  return issue[field] ?? ''
}

/**
 * Saves single fields one at a time against the latest revision. A field that changed elsewhere
 * since the user started on it is reported as a conflict and never overwritten.
 */
export function issueModel(issue, call) {
  let queue = Promise.resolve()
  const model = {
    issue,
    settled: () => queue,
    save(patch, base) {
      const result = queue.then(() => write(patch, base))
      queue = result
      return result
    }
  }
  async function write(patch, base) {
    for (let attempt = 0; ; attempt++) {
      const moved = Object.entries(base).some(([field, value]) => {
        const current = fieldText(model.issue, field)
        const next = Array.isArray(patch[field])
          ? [...patch[field]].sort().join(', ')
          : (patch[field] ?? '')
        return current !== value && current !== next
      })
      if (moved) {
        return { kind: 'conflict' }
      }
      try {
        const { id, revision } = model.issue
        const result = await call('update', { id, ifRevision: revision, ...patch })
        model.issue = { ...result.issue, live: result.issue.live ?? model.issue.live }
        model.changed?.()
        return { kind: 'saved' }
      } catch (error) {
        if (error.code !== 'conflict' || attempt) {
          return { kind: 'error', message: error.message }
        }
        try {
          model.issue = (await call('show', { id: model.issue.id })).issue
          model.changed?.()
        } catch (refresh) {
          return { kind: 'error', message: refresh.message }
        }
      }
    }
  }
  return model
}
