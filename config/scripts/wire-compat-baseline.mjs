import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fetchReleases } from './latest-stable-release.mjs'

const CROSSABLE_TAG = /^v(\d+)\.\d+\.\d+(?:-[A-Za-z0-9][A-Za-z0-9.-]*)?$/

export function selectPublishedWireBaseline(releases, candidate, commitForTag) {
  const published = releases
    .filter(({ tag_name, draft, published_at }) => {
      const major = CROSSABLE_TAG.exec(tag_name)?.[1]
      return !draft && published_at && Number(major) >= 2
    })
    .sort((a, b) => b.published_at.localeCompare(a.published_at))
  for (const { tag_name } of published) {
    const sha = commitForTag(tag_name)
    if (sha !== candidate) {
      return { tag: tag_name, sha }
    }
  }
  throw new Error(`No published v2+ release resolves to a commit outside candidate ${candidate}`)
}

function resolveCommit(ref) {
  return execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { CANDIDATE_SHA, GITHUB_REPOSITORY, GH_TOKEN, GITHUB_OUTPUT } = process.env
  if (resolveCommit('HEAD') !== CANDIDATE_SHA) {
    throw new Error('Wire qualification did not check out the exact candidate SHA')
  }
  const releases = await fetchReleases(GITHUB_REPOSITORY, GH_TOKEN)
  const baseline = selectPublishedWireBaseline(releases, CANDIDATE_SHA, (tag) =>
    resolveCommit(`refs/tags/${tag}`)
  )
  appendFileSync(GITHUB_OUTPUT, `tag=${baseline.tag}\nsha=${baseline.sha}\n`)
  console.log(
    `Qualifying candidate ${CANDIDATE_SHA} against published ${baseline.tag} (${baseline.sha})`
  )
}
