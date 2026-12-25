import { execFileSync } from 'node:child_process'
import {
  REPO_ROOT,
  materializeReleaseCheckout,
  resolveBaselineReleaseRef,
  resolveCommit
} from './release-checkout.ts'
import {
  legacyReleaseRemoteRef,
  legacyReleaseSources,
  quirkyFixture
} from './release-fixture-refs.ts'

function fetchSnapshots(remote: string, refspecs: string[]): void {
  // Checkout uses blob:none. A negotiated fetch can consider missing blobs already present.
  execFileSync(
    'git',
    [
      'fetch',
      '--atomic',
      '--depth=1',
      '--refetch',
      '--no-filter',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      '--no-recurse-submodules',
      remote,
      ...refspecs
    ],
    // A normal fetch of the legacy tags already takes about two minutes.
    { cwd: REPO_ROOT, stdio: 'inherit', timeout: 300_000 }
  )
}

process.env.GIT_NO_LAZY_FETCH = '1'
const baseline = resolveBaselineReleaseRef()
const originCommits = Object.values(quirkyFixture)
fetchSnapshots('origin', [...new Set([resolveCommit(baseline), ...originCommits])])

// The agent-session suite also exercises a release-shaped copy of the checked-out source.
const refs = new Set<string>(['HEAD', baseline, ...originCommits])
for (const { url, fixtures } of legacyReleaseSources) {
  const tags = Object.values(fixtures)
  fetchSnapshots(
    url,
    tags.map(({ ref }) => `refs/tags/${ref}:${legacyReleaseRemoteRef(ref)}`)
  )
  for (const { ref, commit } of tags) {
    const fetched = resolveCommit(legacyReleaseRemoteRef(ref))
    const selected = resolveCommit(ref)
    if (fetched !== commit || selected !== commit) {
      throw new Error(
        `Historical fixture ${ref} must resolve to ${commit}; fetched ${fetched}, selected ${selected}`
      )
    }
    refs.add(ref)
  }
}

// Bound concurrent archive/extraction work while keeping the test workers off Git and the network.
const releases = [...refs]
for (let i = 0; i < releases.length; i += 4) {
  const checkouts = await Promise.all(
    releases.slice(i, i + 4).map((ref) => materializeReleaseCheckout(ref))
  )
  for (const { ref, commit } of checkouts) {
    console.log(`Prepared ${ref} (${commit})`)
  }
}
