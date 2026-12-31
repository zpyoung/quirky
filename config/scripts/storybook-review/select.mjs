import { isMobileBuildInput, isStorybookUiPath } from './scope.mjs'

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
    /^config\/storybook\/(?:main|preview|preview-head|preview-host|renderer-preview|environment|theme)\.[^./]+$/.test(
      path
    )
  )
}

function isMobileShellInput(path) {
  return (
    isMobileBuildInput(path) ||
    (/^(?:mobile\/(?:web-entry|assets)\/|config\/storybook\/Mobile\/(?:mobile-bundle|shell-bridge)\.[^./]+$)/.test(
      path
    ) &&
      isStorybookUiPath(path))
  )
}

function pluginKey(name) {
  return name.toLowerCase().replaceAll('-', '')
}

export function selectStories({ changes, headIndex, baseIndex, files, affectedFiles = [] }) {
  const head = getStories(headIndex)
  const base = getStories(baseIndex)
  const paths = new Set(files.map(normalizePath))
  const affectedPaths = new Set(affectedFiles.map(normalizePath))
  const plugins = new Set()
  let globalChange = false
  let mobileBundleChange = false
  let testOnlyChange = paths.size > 0
  for (const path of paths) {
    if (/\.(?:test|spec)\.[^/]+$|(?:^|\/)__tests__\//.test(path)) {
      continue
    }
    testOnlyChange = false
    globalChange ||= isGlobalConfig(path)
    mobileBundleChange ||= isMobileShellInput(path)
    const plugin = /^plugins\/([^/]+)\//.exec(path)
    if (plugin && isStorybookUiPath(path)) {
      plugins.add(pluginKey(plugin[1]))
    }
  }
  // Resolve native rows through the live index: it owns the display metadata and story type.
  const native = new Map()
  const nativeRows = testOnlyChange ? [] : (changes?.stories ?? [])
  for (const { storyId, statusValue, importPath } of nativeRows) {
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
    } else {
      const pluginStory = plugins.size
        ? /^config\/storybook\/Plugins\/([^./-]+)(?:-host)?\.stories\./.exec(path)
        : null
      if (
        detected === 'related' ||
        globalChange ||
        affectedPaths.has(path) ||
        (mobileBundleChange && path.startsWith('config/storybook/Mobile/')) ||
        (pluginStory && plugins.has(pluginKey(pluginStory[1])))
      ) {
        status = 'related'
      }
    }
    if (status) {
      const snapshotInitial = headIndex.entries[id]?.tags?.includes('snapshot-initial')
      result.push({ id, title, name, status, ...(snapshotInitial && { snapshotInitial }) })
    }
  }
  for (const { id, title, name } of base.values()) {
    if (!head.has(id)) {
      const snapshotInitial = baseIndex.entries[id]?.tags?.includes('snapshot-initial')
      result.push({
        id,
        title,
        name,
        status: 'removed',
        ...(snapshotInitial && { snapshotInitial })
      })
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
