import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { componentCoverage, isLiveStory } from './coverage.mjs'
import { isMobileBuildInput, isStorybookUiPath } from './scope.mjs'

const exceptionsFile = 'config/storybook/coverage-exceptions.json'
const statuses = ['new', 'modified', 'related', 'removed']
const storyExtension = /\.stories\.[cm]?[jt]sx?$/

function isRepoPath(path) {
  return (
    typeof path === 'string' &&
    !/[\\\p{Cc}]/u.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}

function indexStories(index, label) {
  if (!index?.entries || typeof index.entries !== 'object' || Array.isArray(index.entries)) {
    throw new Error(`Invalid ${label} Storybook index: expected an entries object`)
  }
  const live = new Map()
  for (const [key, entry] of Object.entries(index.entries)) {
    if (
      entry?.id !== key ||
      !key ||
      !['story', 'docs'].includes(entry.type) ||
      typeof entry.title !== 'string' ||
      !entry.title.trim() ||
      typeof entry.name !== 'string' ||
      !entry.name.trim() ||
      typeof entry.importPath !== 'string' ||
      (entry.tags !== undefined &&
        (!Array.isArray(entry.tags) || entry.tags.some((tag) => typeof tag !== 'string')))
    ) {
      throw new Error(`Invalid entry in ${label} Storybook index: ${JSON.stringify(key)}`)
    }
    if (!isLiveStory(entry)) {
      continue
    }
    const path = entry.importPath
      .replaceAll('\\', '/')
      .replace(/^(?:\.\/)+/, '')
      .replace(/^storybook\//, 'config/storybook/')
    if (!isRepoPath(path) || !storyExtension.test(path)) {
      throw new Error(
        `Invalid live story importPath in ${label} Storybook index: ${JSON.stringify(entry.importPath)}`
      )
    }
    live.set(key, { path, title: entry.title, name: entry.name })
  }
  return live
}

async function readExceptions(root) {
  let source
  try {
    source = await readFile(join(root, exceptionsFile), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return new Map()
    }
    throw error
  }
  let entries
  try {
    entries = JSON.parse(source)
  } catch (error) {
    throw new Error(`Invalid ${exceptionsFile}: expected valid JSON`, { cause: error })
  }
  if (!Array.isArray(entries)) {
    throw new Error(`Invalid ${exceptionsFile}: expected an array of { path, reason } entries`)
  }
  const exceptions = new Map()
  for (const [i, entry] of entries.entries()) {
    const { path, reason } = entry ?? {}
    if (
      !isRepoPath(path) ||
      /[*?{}[\]!]/.test(path) ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      exceptions.has(path) ||
      Object.keys(entry).length !== 2
    ) {
      throw new Error(
        `Invalid ${exceptionsFile} entry ${i + 1}: specify one unique, exact path and a nonblank reason`
      )
    }
    exceptions.set(path, reason.trim())
  }
  return exceptions
}

function globalStoryInput(path) {
  return (
    /^(?:src\/renderer\/src\/assets\/|src\/shared\/styles\/).*\.css$/.test(path) ||
    /^config\/storybook\/(?:main|preview(?:-head|-host)?|renderer-preview|environment|theme)\.[^/]+$/.test(
      path
    )
  )
}

function mobileBundleInput(path) {
  return (
    ((path.startsWith('mobile/') || path.startsWith('config/storybook/Mobile/')) &&
      !storyExtension.test(path) &&
      isStorybookUiPath(path)) ||
    isMobileBuildInput(path)
  )
}

function sandboxStoryOwner(path) {
  if (path === 'config/storybook/issues.stories.tsx') {
    return 'issues'
  }
  const story = /^config\/storybook\/Plugins\/([^/]+?)(?:-host)?\.stories\./i.exec(path)?.[1]
  if (story === undefined) {
    return null
  }
  if (story === 'SystemExplorer') {
    return 'codeintelligence'
  }
  return story.replaceAll('-', '').toLowerCase()
}

function affectedStories({ files, selected, live, headDependencies, baseDependencies }) {
  const changed = new Set(files)
  const ids = new Set()
  for (const { id, status } of selected) {
    if (status !== 'removed' && live.has(id)) {
      ids.add(id)
    }
  }
  let all = false
  let mobile = false
  let sandboxSdk = false
  const sandboxPlugins = new Set()
  for (const path of changed) {
    const head = headDependencies.get(path)
    const base = baseDependencies.get(path)
    for (const storyId of head ?? []) {
      ids.add(storyId)
    }
    for (const storyId of base ?? []) {
      if (live.has(storyId)) {
        ids.add(storyId)
      }
    }
    all ||= globalStoryInput(path)
    if (!head?.size && !base?.size) {
      mobile ||= mobileBundleInput(path)
      sandboxSdk ||= path.startsWith('src/packages/plugin-sdk/')
      const plugin = /^plugins\/([^/]+)\/src\//.exec(path)?.[1]
      if (plugin && isStorybookUiPath(path)) {
        sandboxPlugins.add(plugin.replaceAll('-', '').toLowerCase())
      }
    }
  }
  for (const [id, { path }] of live) {
    const plugin = sandboxSdk || sandboxPlugins.size ? sandboxStoryOwner(path) : null
    if (
      all ||
      changed.has(path) ||
      (mobile && path.startsWith('config/storybook/Mobile/')) ||
      (plugin !== null && (sandboxSdk || sandboxPlugins.has(plugin)))
    ) {
      ids.add(id)
    }
  }
  return ids
}

function markdown(value) {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[!"#$%&'()*+,\-:;<=>?@[\\\]^_`{|}~]/g, (char) => `&#${char.charCodeAt(0)};`)
}

function examples(rows, describe = (row) => row) {
  const limit = 12
  return [
    ...rows.slice(0, limit).map((row) => `- ${markdown(describe(row))}`),
    ...(rows.length > limit ? [`- … and ${rows.length - limit} more`] : [])
  ]
}

export async function checkAlignment(
  { root, baseRoot, headIndex, baseIndex, files, selected },
  { coverage = componentCoverage } = {}
) {
  if (
    typeof root !== 'string' ||
    !isAbsolute(root) ||
    (baseRoot !== null && (typeof baseRoot !== 'string' || !isAbsolute(baseRoot))) ||
    (baseIndex !== null && baseRoot === null)
  ) {
    throw new Error('Storybook alignment requires absolute repository roots for supplied indexes')
  }
  if (!Array.isArray(files) || files.some((path) => !isRepoPath(path))) {
    throw new Error('Storybook alignment requires repository-relative changed paths')
  }
  if (
    !Array.isArray(selected) ||
    selected.some((row) => typeof row?.id !== 'string' || !row.id || !statuses.includes(row.status))
  ) {
    throw new Error('Storybook alignment requires selected story IDs with known statuses')
  }
  const live = indexStories(headIndex, 'head')
  const previousStories = baseIndex === null ? null : indexStories(baseIndex, 'baseline')
  const headDependencies = new Map()
  const baseDependencies = new Map()
  const [head, base, exceptions, priorExceptions] = await Promise.all([
    coverage({ root, index: headIndex, dependencies: headDependencies, paths: files }),
    baseIndex === null
      ? null
      : coverage({
          root: baseRoot,
          index: baseIndex,
          dependencies: baseDependencies,
          paths: files
        }),
    readExceptions(root),
    baseIndex === null ? null : readExceptions(baseRoot)
  ])
  const failures = []
  const waived = []
  const changed = new Set(files)
  let covered = 0
  let existingGaps = 0
  for (const path of [...head.keys()].sort()) {
    if (head.get(path).size) {
      covered++
      continue
    }
    const previous = base?.get(path)
    let issue = null
    if (previous?.size) {
      issue = 'lost its last live story'
    } else if (base ? !previous || priorExceptions.has(path) : changed.has(path)) {
      issue = 'has no live story'
    }
    if (issue === null) {
      existingGaps++
    } else if (exceptions.has(path)) {
      waived.push(`${path}: ${issue}. ${exceptions.get(path)}`)
    } else {
      failures.push(
        `${path}: ${issue}. Add a live story that imports this module or record an exact-path exception in ${exceptionsFile}.`
      )
    }
  }
  for (const path of [...exceptions.keys()].sort()) {
    if (!head.has(path) || head.get(path).size) {
      failures.push(
        `${path}: stale coverage exception (${head.has(path) ? 'now covered' : 'not a production UI component module'}). Remove it from ${exceptionsFile}.`
      )
    }
  }

  const affected = affectedStories({ files, selected, live, headDependencies, baseDependencies })
  const storyFiles = [...new Set([...affected].map((id) => live.get(id).path))].sort()
  const counts = { new: 0, modified: 0, related: 0, removed: 0 }
  const removed = []
  for (const { id, status } of selected) {
    counts[status]++
    if (status === 'removed' && previousStories?.has(id)) {
      removed.push(id)
    }
  }
  const describeStory = ({ title, name, path }) => `${title} / ${name} (${path})`
  const summary = [
    '## Storybook alignment',
    '',
    `${covered}/${head.size} production UI component modules covered by live stories; ${existingGaps} unchanged gaps; ${waived.length} exceptions applied; ${failures.length} failures.`,
    `${affected.size} affected live stories in ${storyFiles.length} files. Review selection: ${counts.new} new, ${counts.modified} modified, ${counts.related} related, ${counts.removed} removed.`,
    ...(base
      ? []
      : ['No baseline Storybook: only changed production UI modules are checked for new gaps.']),
    ...(failures.length ? ['', '### Coverage failures', ...examples(failures)] : []),
    ...(waived.length ? ['', '### Exceptions applied', ...examples(waived)] : []),
    ...(affected.size
      ? [
          '',
          '### Affected story examples',
          ...examples([...affected].sort(), (id) => describeStory(live.get(id)))
        ]
      : []),
    ...(removed.length
      ? [
          '',
          '### Removed story examples',
          ...examples(removed.sort(), (id) => describeStory(previousStories.get(id)))
        ]
      : []),
    ''
  ].join('\n')
  return { summary, failures, storyFiles }
}
