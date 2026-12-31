import { execFile } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { checkAlignment } from './alignment.mjs'
import { captureStories } from './capture.mjs'
import { serializeReviewData } from './publish.mjs'
import { renderReview } from './render.mjs'
import { selectStories } from './select.mjs'
import { assembleParts, requirePlanSource, shardIndices, storiesForShard } from './shards.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const exec = promisify(execFile)

async function command(file, args) {
  try {
    const { stdout } = await exec(file, args, { cwd: root, maxBuffer: 16 * 1024 * 1024 })
    return stdout
  } catch (error) {
    const output = [error.stdout?.trim(), error.stderr?.trim()].filter(Boolean).join('\n')
    throw new Error(`${file} ${args.join(' ')} failed: ${output || error.message}`, {
      cause: error
    })
  }
}

async function readIndex(dir) {
  const path = join(dir, 'index.json')
  try {
    const index = JSON.parse(await readFile(path, 'utf8'))
    if (!index?.entries || typeof index.entries !== 'object' || Array.isArray(index.entries)) {
      throw new Error('missing entries object')
    }
    return index
  } catch (error) {
    throw new Error(`Could not read Storybook index ${path}: ${error.message}`, { cause: error })
  }
}

async function detectChanges(base) {
  const stdout = await command('pnpm', [
    'exec',
    'storybook',
    'tools',
    '--config-dir',
    'config/storybook',
    '--no-attach',
    '--json',
    'stories',
    'changed',
    '--since',
    base
  ])
  let changes
  try {
    // In Storybook 11.1 --json prints the tool's data directly, not an envelope.
    changes = JSON.parse(stdout)
  } catch (error) {
    throw new Error(
      `Storybook stories changed did not return JSON: ${stdout.trim().slice(0, 1000)}`,
      { cause: error }
    )
  }
  if (
    !Array.isArray(changes?.stories) ||
    !Array.isArray(changes.pendingFiles) ||
    !Array.isArray(changes.unindexedStoryFiles)
  ) {
    throw new Error(
      'Unexpected Storybook stories changed JSON: expected stories, pendingFiles and unindexedStoryFiles arrays'
    )
  }
  const incomplete = []
  if (changes.pendingFiles.length) {
    incomplete.push(`pending files: ${changes.pendingFiles.join(', ')}`)
  }
  if (changes.unindexedStoryFiles.length) {
    incomplete.push(`unindexed story files: ${changes.unindexedStoryFiles.join(', ')}`)
  }
  if (incomplete.length) {
    throw new Error(`Storybook change detection is incomplete (${incomplete.join('; ')})`)
  }
  return changes
}

async function planReview({ base, headDir, baseDir, outputDir }) {
  if (!/^[0-9a-f]{40}$/i.test(base)) {
    throw new Error('Expected the full 40-character merge-base SHA')
  }

  // Storybook includes uncommitted and untracked files even with --since. Its
  // input must match the commit whose static build is being reviewed.
  if (await command('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'])) {
    throw new Error(
      'Build the Storybook review from a clean checkout; keep generated files under the ignored out/ directory'
    )
  }

  const [head, changedPaths, headIndex, baseIndex, changes] = await Promise.all([
    command('git', ['rev-parse', 'HEAD']),
    command('git', ['diff', '--name-only', '-z', '--no-renames', base, 'HEAD', '--']),
    readIndex(headDir),
    baseDir ? readIndex(baseDir) : null,
    detectChanges(base)
  ])
  const files = changedPaths ? changedPaths.slice(0, -1).split('\0') : []
  const selection = { changes, headIndex, baseIndex, files }
  const selected = selectStories(selection)
  const alignment = await checkAlignment({
    root,
    baseRoot: baseDir ? resolve(baseDir, '../..') : null,
    headIndex,
    baseIndex,
    files,
    selected
  })
  await mkdir(outputDir, { recursive: true })
  await Promise.all([
    writeFile(join(outputDir, 'affected.json'), `${JSON.stringify(alignment.storyFiles)}\n`),
    writeFile(join(outputDir, 'alignment.md'), alignment.summary)
  ])
  const stories = alignment.storyFiles.length
    ? selectStories({ ...selection, affectedFiles: alignment.storyFiles })
    : selected
  const source = head.trim()
  return {
    base,
    // The publisher binds artifacts to workflow_run.head_sha, the verified PR parent.
    head: process.env.STORYBOOK_PR_HEAD || source,
    source,
    hasBaseline: Boolean(baseDir),
    changedFileCount: files.length,
    failures: alignment.failures,
    stories,
    shards: shardIndices(stories.length)
  }
}

async function writeReview(plan, stories, { headDir, outputDir }) {
  const { base, head } = plan
  const review = { base, head, stories }

  // Both pages carry every screenshot. Write one at a time to limit peak memory.
  await writeFile(
    join(headDir, 'review.html'),
    renderReview(review, { all: false, embedded: false })
  )
  await writeFile(
    join(headDir, 'affected.html'),
    renderReview(review, { all: true, embedded: false })
  )
  await writeFile(join(outputDir, 'review.json'), serializeReviewData(review))

  const counts = { new: 0, modified: 0, related: 0, removed: 0 }
  for (const { status } of stories) {
    counts[status]++
  }
  console.log(
    `Storybook review ${base.slice(0, 12)} → ${head.slice(0, 12)}: ${plan.changedFileCount} changed files, ${stories.length} stories (${counts.new} new, ${counts.modified} modified, ${counts.related} related, ${counts.removed} removed).`
  )
  if (!plan.hasBaseline) {
    console.log('No baseline Storybook supplied; before screenshots are unavailable.')
  }
  console.log(
    `Wrote review.html and affected.html in ${relative(root, headDir)}, and review.json, affected.json and alignment.md in ${relative(root, outputDir)}.`
  )
  if (plan.failures.length) {
    throw new Error(
      `Storybook alignment failed (${plan.failures.length}): see ${relative(root, join(outputDir, 'alignment.md'))}.`
    )
  }
  return review
}

export async function buildReview(options) {
  const plan = await planReview(options)
  const stories = await captureStories({ ...options, stories: plan.stories })
  return writeReview(plan, stories, options)
}

async function runSharded(mode, lane, options) {
  const { headDir, outputDir } = options
  const planFile = join(outputDir, 'plan.json')
  if (mode === '--plan') {
    const plan = await planReview(options)
    await writeFile(planFile, `${JSON.stringify(plan)}\n`)
    return
  }

  const [contents, revision] = await Promise.all([
    readFile(planFile, 'utf8'),
    command('git', ['rev-parse', 'HEAD'])
  ])
  const plan = JSON.parse(contents)
  const source = revision.trim()
  const binding = hash('sha256', contents)
  if (
    !Array.isArray(plan?.stories) ||
    !Array.isArray(plan.failures) ||
    typeof plan.hasBaseline !== 'boolean' ||
    JSON.stringify(plan.shards) !== JSON.stringify(shardIndices(plan.stories.length))
  ) {
    throw new Error('Invalid Storybook capture plan')
  }

  if (mode === '--capture') {
    requirePlanSource(plan, source)
    const index = Number(lane)
    if (String(index) !== lane || !plan.shards.includes(index)) {
      throw new Error(`Unknown Storybook capture lane ${lane}`)
    }
    const stories = await captureStories({
      stories: storiesForShard(plan, index),
      headDir,
      baseDir: plan.hasBaseline ? resolve(root, 'out/storybook-base') : null
    })
    await writeFile(
      join(outputDir, `part-${index}.json`),
      `${JSON.stringify({ index, source, binding, stories })}\n`
    )
    return
  }

  const stories = await assembleParts(plan, binding, source, readParts(outputDir))
  await writeReview(plan, stories, options)
}

async function* readParts(outputDir) {
  for (const name of await readdir(outputDir)) {
    if (!name.startsWith('part-') || !name.endsWith('.json')) {
      continue
    }
    const part = JSON.parse(await readFile(join(outputDir, name), 'utf8'))
    if (name !== `part-${part?.index}.json`) {
      throw new Error(`Storybook capture part filename does not match its lane: ${name}`)
    }
    yield part
  }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2)
  const sharded = mode?.startsWith('--')
  const valid = sharded
    ? (mode === '--plan' && args.length >= 1 && args.length <= 2) ||
      (mode === '--capture' && args.length === 1) ||
      (mode === '--assemble' && args.length === 0)
    : mode && args.length <= 1
  if (!valid) {
    console.error(
      'Usage: node config/scripts/storybook-review/build.mjs ' +
        '(<merge-base-sha> [baseline-storybook-dir] | --plan <merge-base-sha> [original-base-dir] | --capture <index> | --assemble)'
    )
    process.exitCode = 1
  } else {
    const [base, baseline] = sharded ? args : [mode, ...args]
    const options = {
      base,
      headDir: resolve(root, 'out/storybook'),
      baseDir: baseline ? resolve(baseline) : null,
      outputDir: resolve(root, 'out/storybook-review')
    }
    try {
      await (sharded ? runSharded(mode, args[0], options) : buildReview(options))
    } catch (error) {
      console.error(`Could not build Storybook review: ${error.message}`)
      process.exitCode = 1
    }
  }
}
