import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { PNG } from 'pngjs'
import { readActionsApi } from './ci-actions-api.mjs'

function ensure(value, message) {
  if (!value) {
    throw new Error(`UI evidence: ${message}`)
  }
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const stem = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function verifyRun(entry, run, repository) {
  ensure(
    run.id === entry.runId &&
      run.head_repository?.full_name === repository &&
      run.path?.split('@')[0] === '.github/workflows/e2e.yml' &&
      run.event === 'workflow_dispatch' &&
      run.status === 'completed' &&
      run.conclusion === 'success',
    `${entry.id} needs a passing E2E dispatch in ${repository}`
  )
}

export function collectProof(entry, archives) {
  const tests = []
  const images = new Map()
  for (const files of archives) {
    ensure(files['ui-receipt.json'], `run ${entry.runId} has no passing Playwright receipt`)
    const receipt = JSON.parse(new TextDecoder().decode(files['ui-receipt.json']))
    ensure(
      receipt.sourceSha === entry.sourceSha && receipt.runId === entry.runId,
      'wrong tested commit or run'
    )
    const bytes = new Map()
    for (const [name, png] of Object.entries(files)) {
      if (name.endsWith('.png')) {
        bytes.set(hash(png), png)
      }
    }
    for (const test of receipt.tests) {
      if (!entry.specs.includes(test.spec)) {
        continue
      }
      tests.push(test)
      for (const { name, digest } of test.screenshots) {
        const data = bytes.get(digest)
        if (data && stem.test(name)) {
          const key = `${test.spec}:${name}`
          ensure(!images.has(key), `ambiguous evidence for ${key}; use one capture per case`)
          images.set(key, { name, spec: test.spec, data })
        }
      }
    }
  }
  for (const spec of entry.specs) {
    ensure(
      tests.some((test) => test.spec === spec),
      `no passing tests for ${spec}`
    )
  }
  ensure(images.size, 'no uploaded PNGs matched successful test attachments')
  return { tests, images }
}

async function download(artifact) {
  ensure(
    artifact && !artifact.expired && artifact.size_in_bytes < 100 * 1024 * 1024,
    'missing, expired or oversized screenshot artifact'
  )
  const response = await fetch(
    `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/actions/artifacts/${artifact.id}/zip`,
    {
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
      signal: AbortSignal.timeout(60_000)
    }
  )
  ensure(response.ok, `artifact download failed (${response.status})`)
  const data = new Uint8Array(await response.arrayBuffer())
  ensure(`sha256:${hash(data)}` === artifact.digest, 'artifact digest mismatch')
  let total = 0
  return unzipSync(data, {
    filter(file) {
      if (file.name !== 'ui-receipt.json' && !file.name.endsWith('.png')) {
        return false
      }
      total += file.originalSize
      ensure(
        file.originalSize <= 8 * 1024 * 1024 && total <= 128 * 1024 * 1024,
        'screenshot archive exceeds the review limits'
      )
      return true
    }
  })
}

export async function loadProof(entry, audit = false) {
  const path = `actions/runs/${entry.runId}`
  if (!audit) {
    verifyRun(entry, await readActionsApi(path), process.env.GITHUB_REPOSITORY)
  }
  const { artifacts } = await readActionsApi(`${path}/artifacts?per_page=100`)
  const captures = artifacts.filter(({ name }) =>
    /^appearance-screenshots(?:-lane-\d+)?$/.test(name)
  )
  const selected = audit ? captures.map(({ name }) => name) : entry.artifacts
  const archives = []
  for (const name of selected) {
    archives.push(await download(captures.find((item) => item.name === name)))
  }
  return collectProof(entry, archives)
}

export function screenCases(proof, plan, { prefix, spec, platform }) {
  const tests = proof.tests.filter((test) => test.spec === spec)
  const images = [...proof.images.values()].filter(
    (image) => image.spec === spec && image.name.startsWith(`${prefix}-`)
  )
  for (const theme of ['light', 'dark']) {
    for (const width of ['regular', 'narrow']) {
      const label = `${prefix}-${theme}-${width}-populated`
      ensure(
        images.some(({ name }) => name === label),
        `missing ${label}`
      )
    }
  }
  const states = new Set(
    images.map(
      ({ name }) =>
        /^(?:light|dark)-(?:regular|narrow)-(.+)$/.exec(name.slice(prefix.length + 1))?.[1]
    )
  )
  for (const state of ['long', ...plan.states]) {
    ensure(states.has(state), `missing ${prefix} ${state} state`)
  }
  if (platform === 'desktop') {
    ensure(
      tests.some((test) => /\bkeyboard\b/i.test(test.title)),
      `${spec} needs a passing keyboard case`
    )
  }
  if (plan.remote) {
    ensure(
      tests.some((test) => /\blatency\b/i.test(test.title)),
      `${spec} needs a passing latency case`
    )
  }
  return images
}

export function pixelsChanged(before, after) {
  const decode = (data) => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    ensure(
      bytes.length >= 24 && bytes.readUInt32BE(16) * bytes.readUInt32BE(20) <= 16_000_000,
      'invalid screenshot dimensions'
    )
    return PNG.sync.read(bytes)
  }
  const left = decode(before)
  const right = decode(after)
  return left.width !== right.width || left.height !== right.height || !left.data.equals(right.data)
}

export function independentApproval(reviews, { head, author, runId }) {
  const decisions = new Map()
  for (const review of reviews) {
    const login = review.user?.login
    if (
      login &&
      login !== author &&
      review.commit_id === head &&
      ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(review.author_association) &&
      ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)
    ) {
      decisions.set(login, review)
    }
  }
  const latest = [...decisions.values()]
  return (
    !latest.some(({ state }) => state === 'CHANGES_REQUESTED') &&
    latest.some(({ state, body }) => {
      const lines = body?.split(/\r?\n/).map((line) => line.trim()) ?? []
      return (
        state === 'APPROVED' &&
        lines.includes(`UI review: ${runId}`) &&
        [
          'consistency',
          'hierarchy',
          'craft',
          'simplicity',
          'interaction',
          'accessibility',
          'resilience',
          'copy'
        ].every((dimension) => lines.includes(`${dimension}: pass`)) &&
        lines.some((line) => /^Observed: .{20,}$/.test(line))
      )
    })
  )
}
