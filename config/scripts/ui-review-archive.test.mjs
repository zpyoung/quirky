import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import { PNG } from 'pngjs'
import { afterEach, expect, it, vi } from 'vitest'
import { loadProof, loadVerifiedProofArchives } from './ui-review-evidence.mjs'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const repo = 'org/project'
const spec = 'tests/e2e/gallery.spec.ts'
const name = 'appearance-screenshots'
const entry = {
  id: 'gallery',
  runId: 42,
  sourceSha: 'a'.repeat(40),
  specs: [spec],
  artifacts: [name]
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const png = PNG.sync.write(new PNG({ width: 1, height: 1 }))
const receipt = (screenshots) =>
  Buffer.from(
    JSON.stringify({
      sourceSha: entry.sourceSha,
      runId: entry.runId,
      tests: [{ spec, title: 'passed case', screenshots }]
    })
  )
const capture = zipSync({
  'ui-receipt.json': receipt([{ name: 'gallery', digest: hash(png) }]),
  'gallery.png': png
})
const artifact = (id, zip, created_at = '2026-12-28T00:03:00Z') => ({
  id,
  name,
  size_in_bytes: zip.byteLength,
  digest: `sha256:${hash(zip)}`,
  expired: false,
  created_at
})
const run = {
  id: entry.runId,
  head_sha: entry.sourceSha,
  head_repository: { full_name: repo },
  path: '.github/workflows/e2e.yml',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
  run_attempt: 2
}
const job = (attempt) => ({
  id: attempt,
  name: 'changed e2e specs',
  run_attempt: attempt,
  run_id: run.id,
  head_sha: run.head_sha,
  status: 'completed',
  conclusion: 'success',
  started_at: `2026-12-28T00:0${attempt * 2 - 1}:00Z`,
  completed_at: `2026-12-28T00:0${attempt * 2}:00Z`,
  steps: [
    'Run changed E2E specs',
    'Record the tested source and passing rendered specs',
    'Publish UI evidence manifest',
    'Upload appearance screenshots'
  ].map((name) => ({ name, conclusion: 'success' }))
})

it.each([true, false])(
  'uses later job and artifact pages, rejecting an old archive when latest upload is absent (%s)',
  async (hasCurrent) => {
    vi.stubEnv('GITHUB_REPOSITORY', repo)
    const old = artifact(10, capture, '2026-12-28T00:01:30Z')
    const latest = artifact(11, capture, '2026-12-28T00:03:30Z')
    const unrelated = { ...latest, name: 'test-results', id: 12 }
    vi.mocked(execFileSync).mockImplementation((_, args) => {
      expect(args.slice(0, 3)).toEqual(['api', '--paginate', '--slurp'])
      if (args[3].endsWith('/jobs?filter=all&per_page=100')) {
        return JSON.stringify([
          { total_count: 2, jobs: [job(1)] },
          { total_count: 2, jobs: [job(2)] }
        ])
      }
      expect(args[3]).toMatch(/\/artifacts\?per_page=100$/)
      return JSON.stringify([
        { total_count: 2, artifacts: [old] },
        { total_count: 2, artifacts: [hasCurrent ? latest : unrelated] }
      ])
    })
    vi.stubGlobal('fetch', async (url) => {
      if (url.endsWith(`/actions/runs/${entry.runId}`)) {
        return Response.json(run)
      }
      expect(url).toMatch(/\/artifacts\/11\/zip$/)
      return new Response(capture)
    })
    if (hasCurrent) {
      const proof = await loadProof(entry)
      expect([...proof.images.keys()]).toEqual([`${spec}:gallery`])
    } else {
      await expect(loadProof(entry)).rejects.toThrow(
        /run 42, artifact appearance-screenshots.*latest/
      )
    }
  }
)

it('identifies the run and archive when verification fails', async () => {
  vi.stubGlobal('fetch', async () => new Response(capture))
  const broken = { ...artifact(11, capture), digest: 'sha256:invalid' }
  await expect(loadVerifiedProofArchives(entry, [broken])).rejects.toThrow(
    /run 42, artifact appearance-screenshots \(11\).*digest mismatch/
  )
})

it('applies the expansion limit across archives, including unused files', async () => {
  const unused = new Uint8Array(8 * 1024 * 1024)
  const entries = { 'ui-receipt.json': receipt([]) }
  for (let i = 0; i < 8; i++) {
    entries[`unused-${i}.png`] = unused
  }
  const zip = zipSync(entries, { level: 1 })
  vi.stubGlobal('fetch', async () => new Response(zip))
  const first = artifact(11, zip)
  const second = { ...first, id: 12, name: 'appearance-screenshots-lane-2' }
  await expect(loadVerifiedProofArchives(entry, [first, second])).rejects.toThrow(
    /run 42, artifact appearance-screenshots-lane-2 \(12\).*proof expansion limit/
  )
})
