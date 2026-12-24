import { execFile } from 'node:child_process'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { folderDigest } from './folder-digest.mjs'
import { CHECK_FOLDER } from './task-corpus.mjs'

const run = promisify(execFile)
const REPOSITORY = path.resolve(import.meta.dirname, '..', '..', '..')
const FILTER = ['--filter=blob:none']
const SOURCE_URL = 'https://github.com/zpyoung/quirky'

async function git(args, options) {
  const { stdout } = await run('git', args, { maxBuffer: 16 * 1024 * 1024, ...options })
  return stdout.trim()
}

async function hasCommit(gitDir, revision) {
  try {
    await git(['--git-dir', gitDir, 'cat-file', '-e', `${revision}^{commit}`])
    return true
  } catch {
    return false
  }
}

async function fetchRevisions(cacheFolder, sourceUrl, tasks) {
  const inCache = (...args) => git(['--git-dir', cacheFolder, ...args])
  const fetchObjects = (objects) =>
    inCache(
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-auto-gc',
      '--depth=1',
      ...FILTER,
      'origin',
      ...objects
    )
  await git(['init', '--quiet', '--bare', cacheFolder])
  await inCache('config', 'remote.origin.url', sourceUrl)
  await fetchObjects([...new Set(tasks.map(({ revision }) => revision))])
  const listings = await Promise.all(
    tasks.map(({ revision, files }) =>
      inCache('ls-tree', '--format=%(objectname)', revision, '--', ...files)
    )
  )
  // One request for every file, because checking them out would fetch each on its own
  await fetchObjects([...new Set(listings.flatMap((listing) => listing.split('\n')))])
}

/**
 * Finds a repository that holds each task's pinned revision. It reads this checkout where it can and
 * otherwise fetches single commits into `cacheFolder`, so a shallow checkout is left as it is.
 */
export async function openTaskSource(tasks, { cacheFolder, sourceUrl = SOURCE_URL }) {
  const checkout = await git(['rev-parse', '--absolute-git-dir'], { cwd: REPOSITORY })
  const sources = new Map()
  const missing = []
  for (const task of tasks) {
    const { revision } = task
    if (await hasCommit(checkout, revision)) {
      sources.set(revision, checkout)
    } else {
      sources.set(revision, cacheFolder)
      if (!(await hasCommit(cacheFolder, revision))) {
        missing.push(task)
      }
    }
  }
  if (missing.length > 0) {
    await fetchRevisions(cacheFolder, sourceUrl, missing)
  }
  return (revision) => sources.get(revision)
}

async function writeFiles(folder, files) {
  for (const { name, content } of files) {
    const file = path.join(folder, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

/** Builds what a worker of this task may see: pinned files, starter files and public checks. */
export async function buildTaskSnapshot(task, { gitDir, folder }) {
  await mkdir(folder, { recursive: true })
  // Its own index, because checking files out updates one and this repository's is in use
  const index = `${folder}.index`
  await git(
    [
      '-c',
      'core.autocrlf=false',
      '--git-dir',
      gitDir,
      '--work-tree',
      folder,
      'checkout',
      task.revision,
      '--',
      ...task.files
    ],
    { cwd: folder, env: { ...process.env, GIT_INDEX_FILE: index } }
  )
  await rm(index, { force: true })
  await writeFiles(folder, task.starter)
  await writeFiles(path.join(folder, CHECK_FOLDER), task.publicChecks)
  return folderDigest(folder)
}

/** Builds each task's snapshot once and refuses any that differs from its pinned digest. */
export async function prepareSnapshots(tasks, { root, cacheFolder, sourceUrl }) {
  const sourceFor = await openTaskSource(tasks, { cacheFolder, sourceUrl })
  const snapshots = new Map()
  for (const task of tasks) {
    const folder = path.join(root, task.taskId)
    const digest = await buildTaskSnapshot(task, { gitDir: sourceFor(task.revision), folder })
    if (digest !== task.snapshotDigest) {
      throw new Error(`${task.taskId}: the snapshot is ${digest}, not ${task.snapshotDigest}`)
    }
    snapshots.set(task.taskId, folder)
  }
  return snapshots
}

export async function copySnapshot(snapshot, folder) {
  await cp(snapshot, folder, { recursive: true, errorOnExist: true, force: false })
}
