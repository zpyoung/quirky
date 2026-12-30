const category = { new: 0, modified: 1, related: 2, removed: 3 }

const nativeStatus = {
  'status-value:new': 'new',
  'status-value:modified': 'modified',
  'status-value:affected': 'related'
}

function normalizePath(path) {
  return path
    ?.replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^storybook\//, 'config/storybook/')
}

function getStories(index) {
  const stories = new Map()
  for (const { id, title, name, type, subtype, importPath } of Object.values(
    index?.entries ?? {}
  )) {
    if (type !== 'story' || subtype === 'test') {
      continue
    }
    const path = normalizePath(importPath)
    if (/^(?:config\/storybook\/)?collections\//.test(path)) {
      continue
    }
    stories.set(id, { id, title, name, path })
  }
  return stories
}

function isGlobalConfig(path) {
  return (
    path === 'src/renderer/src/assets/main.css' ||
    /^config\/storybook\/(?:main|preview|preview-head|environment|theme)(?:\.[^/]+)$/.test(path)
  )
}

export function selectStories({ changes, headIndex, baseIndex, files }) {
  const head = getStories(headIndex)
  const base = getStories(baseIndex)
  const paths = new Set(files.map(normalizePath))
  const globalChange = files.some((file) => isGlobalConfig(normalizePath(file)))
  // Resolve native rows through the live index: it owns the display metadata and story type.
  const native = new Map()
  for (const { storyId, statusValue, importPath } of changes?.stories ?? []) {
    const story = head.get(storyId)
    if (!story || story.path !== normalizePath(importPath)) {
      continue
    }
    const status = Object.hasOwn(nativeStatus, statusValue) ? nativeStatus[statusValue] : undefined
    // With no base index, only trust native "new" on a changed story file.
    if (!status || (status === 'new' && !baseIndex && !paths.has(story.path))) {
      continue
    }
    const existing = native.get(storyId)
    if (!existing || category[status] < category[existing]) {
      native.set(storyId, status)
    }
  }

  const result = []
  for (const { id, title, name, path } of head.values()) {
    const previous = base.get(id)
    const detected = native.get(id)
    const changedEntry =
      previous && (previous.path !== path || previous.title !== title || previous.name !== name)
    let status
    if (baseIndex ? !previous : detected === 'new') {
      status = 'new'
    } else if (paths.has(path) || changedEntry || detected === 'new' || detected === 'modified') {
      status = 'modified'
    } else if (globalChange || detected === 'related') {
      status = 'related'
    }
    if (status) {
      result.push({ id, title, name, status })
    }
  }
  for (const { id, title, name } of base.values()) {
    if (!head.has(id)) {
      result.push({ id, title, name, status: 'removed' })
    }
  }
  return result.sort(
    (a, b) =>
      category[a.status] - category[b.status] ||
      a.title.localeCompare(b.title, 'en') ||
      a.name.localeCompare(b.name, 'en') ||
      a.id.localeCompare(b.id, 'en')
  )
}
