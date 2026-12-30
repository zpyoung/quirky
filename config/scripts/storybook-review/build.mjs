import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { checkAlignment } from './alignment.mjs'
import { captureStories } from './capture.mjs'
import { serializeReviewData } from './publish.mjs'
import { renderReview } from './render.mjs'
import { selectStories } from './select.mjs'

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

export async function buildReview({ base, headDir, baseDir, outputDir }) {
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
  const capture = alignment.storyFiles.length
    ? selectStories({ ...selection, affectedFiles: alignment.storyFiles })
    : selected
  const stories = capture.length ? await captureStories({ stories: capture, headDir, baseDir }) : []
  // The publisher binds artifacts to workflow_run.head_sha, the verified PR parent.
  const review = { base, head: process.env.STORYBOOK_PR_HEAD || head.trim(), stories }

  const reviewPage = renderReview(review, { all: false, embedded: false })
  const affectedPage = renderReview(review, { all: true, embedded: false })
  const metadata = join(outputDir, 'review.json')
  await Promise.all([
    writeFile(join(headDir, 'review.html'), reviewPage),
    writeFile(join(headDir, 'affected.html'), affectedPage),
    writeFile(metadata, serializeReviewData(review))
  ])

  const counts = { new: 0, modified: 0, related: 0, removed: 0 }
  for (const { status } of stories) {
    counts[status]++
  }
  console.log(
    `Storybook review ${base.slice(0, 12)} → ${review.head.slice(0, 12)}: ${files.length} changed files, ${stories.length} stories (${counts.new} new, ${counts.modified} modified, ${counts.related} related, ${counts.removed} removed).`
  )
  if (!baseDir) {
    console.log('No baseline Storybook supplied; before screenshots are unavailable.')
  }
  console.log(
    `Wrote review.html and affected.html in ${relative(root, headDir)}, and review.json, affected.json and alignment.md in ${relative(root, outputDir)}.`
  )
  if (alignment.failures.length) {
    throw new Error(
      `Storybook alignment failed (${alignment.failures.length}): see ${relative(root, join(outputDir, 'alignment.md'))}.`
    )
  }
  return review
}

if (import.meta.main) {
  const [base, baseline, ...extra] = process.argv.slice(2)
  if (!base || extra.length) {
    console.error(
      'Usage: node config/scripts/storybook-review/build.mjs <merge-base-sha> [baseline-storybook-dir]'
    )
    process.exitCode = 1
  } else {
    try {
      await buildReview({
        base,
        headDir: resolve(root, 'out/storybook'),
        baseDir: baseline ? resolve(baseline) : null,
        outputDir: resolve(root, 'out/storybook-review')
      })
    } catch (error) {
      console.error(`Could not build Storybook review: ${error.message}`)
      process.exitCode = 1
    }
  }
}
