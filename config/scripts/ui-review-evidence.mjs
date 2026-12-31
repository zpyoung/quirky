import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { PNG } from 'pngjs'
import { readActionsApi } from './ci-actions-api.mjs'
import { latestUiJobs, listUiActions, uiArtifactMatches } from './ci-ui-evidence.mjs'

function ensure(value, message) {
  if (!value) {
    throw new Error(`UI evidence: ${message}`)
  }
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const stem = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const captureArchive = /^appearance-screenshots(?:-lane-([1-9]\d*))?$/
const maxDownload = 100 * 1024 * 1024
const maxFile = 8 * 1024 * 1024
const maxExpandedProof = 128 * 1024 * 1024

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

function decode(data) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  ensure(
    bytes.length >= 33 && bytes.readUInt32BE(8) === 13 && bytes.readUInt32BE(12) === 0x49484452,
    'invalid PNG header'
  )
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  ensure(width && height && width * height <= 16_000_000, 'invalid screenshot dimensions')
  // pngjs trusts later IHDR chunks and inflates interlaced data without a size limit.
  const interlaced = bytes[28] === 1 ? [] : undefined
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const end = offset + length + 12
    ensure(end <= bytes.length && type !== 'IHDR', 'invalid PNG chunk')
    ensure(type !== 'PLTE' || length <= 768, 'invalid PNG palette')
    if (type === 'IEND') {
      break
    }
    if (type === 'IDAT' && interlaced) {
      interlaced.push(bytes.subarray(offset + 8, end - 4))
    }
    offset = end
  }
  if (interlaced) {
    // Allow up to 16-bit RGBA pixels and the filter bytes for the seven Adam7 passes.
    inflateSync(Buffer.concat(interlaced), { maxOutputLength: width * height * 8 + height * 2 + 7 })
  }
  return PNG.sync.read(bytes)
}

function collectArchive(entry, files, { tests, images }) {
  ensure(files['ui-receipt.json'], `run ${entry.runId} has no passing Playwright receipt`)
  const receipt = JSON.parse(new TextDecoder().decode(files['ui-receipt.json']))
  ensure(
    receipt.sourceSha === entry.sourceSha && receipt.runId === entry.runId,
    'wrong tested commit or run'
  )
  const selected = receipt.tests.filter((test) => entry.specs.includes(test.spec))
  if (!selected.length) {
    return
  }
  const bytes = new Map()
  if (selected.some((test) => test.screenshots.length)) {
    for (const [name, png] of Object.entries(files)) {
      if (name.endsWith('.png')) {
        bytes.set(hash(png), png)
      }
    }
  }
  for (const test of selected) {
    tests.push(test)
    for (const { name, digest } of test.screenshots) {
      const data = bytes.get(digest)
      if (data && stem.test(name)) {
        const key = `${test.spec}:${name}`
        ensure(!images.has(key), `ambiguous evidence for ${key}; use one capture per case`)
        try {
          decode(data)
        } catch (cause) {
          throw new Error(`UI evidence: ${key} is not a valid review PNG: ${cause.message}`, {
            cause
          })
        }
        images.set(key, { name, spec: test.spec, data })
      }
    }
  }
}

function requireCoverage(entry, proof) {
  for (const spec of entry.specs) {
    ensure(
      proof.tests.some((test) => test.spec === spec),
      `run ${entry.runId} has no passing tests for ${spec}`
    )
  }
  ensure(
    proof.images.size,
    `run ${entry.runId}: no uploaded PNGs matched successful test attachments`
  )
  return proof
}

export function collectProof(entry, archives) {
  const proof = { tests: [], images: new Map() }
  for (const files of archives) {
    collectArchive(entry, files, proof)
  }
  return requireCoverage(entry, proof)
}

async function download(artifact, budget) {
  ensure(
    artifact.expired === false &&
      artifact.size_in_bytes > 0 &&
      artifact.size_in_bytes < maxDownload,
    'missing, expired or oversized screenshot artifact'
  )
  const response = await fetch(
    `${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${process.env.GITHUB_REPOSITORY}/actions/artifacts/${artifact.id}/zip`,
    {
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
      signal: AbortSignal.timeout(60_000)
    }
  )
  ensure(response.ok, `artifact download failed (${response.status})`)
  ensure(response.body, 'artifact download has no body')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    ensure(size < maxDownload, 'artifact download exceeds the review limit')
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks, size)
  ensure(`sha256:${hash(data)}` === artifact.digest, 'artifact digest mismatch')
  return unzipSync(data, {
    filter(file) {
      if (file.name !== 'ui-receipt.json' && !file.name.endsWith('.png')) {
        return false
      }
      ensure(
        file.compression !== 0 || file.size === file.originalSize,
        'invalid stored ZIP entry size'
      )
      ensure(file.originalSize <= maxFile, 'screenshot archive entry exceeds the review limit')
      budget.expanded += file.originalSize
      ensure(
        budget.expanded <= maxExpandedProof,
        'combined screenshot archives exceed the proof expansion limit'
      )
      return true
    }
  })
}

/**
 * Load receipt archives after the caller independently establishes repository, run, workflow,
 * successful lane attempt and artifact provenance in GITHUB_REPOSITORY. This validates bytes and
 * receipts, not jobs.
 */
export async function loadVerifiedProofArchives(entry, artifacts) {
  const budget = { expanded: 0 }
  const proof = { tests: [], images: new Map() }
  for (const artifact of artifacts) {
    try {
      collectArchive(entry, await download(artifact, budget), proof)
    } catch (cause) {
      throw new Error(
        `UI evidence: run ${entry.runId}, artifact ${artifact.name} (${artifact.id}): ${cause.message}`,
        { cause }
      )
    }
  }
  return requireCoverage(entry, proof)
}

export async function loadProof(entry) {
  const path = `runs/${entry.runId}`
  const run = await readActionsApi(`actions/${path}`)
  verifyRun(entry, run, process.env.GITHUB_REPOSITORY)
  ensure(
    Number.isSafeInteger(run.run_attempt) &&
      run.run_attempt > 0 &&
      /^[a-f0-9]{40}$/.test(run.head_sha),
    `run ${entry.runId} has no valid E2E attempt metadata`
  )
  const lanes = latestUiJobs(run, listUiActions(`${path}/jobs?filter=all&per_page=100`, 'jobs'))
  const artifacts = listUiActions(`${path}/artifacts?per_page=100`, 'artifacts')
  const selected = entry.artifacts.map((name) => {
    const match = captureArchive.exec(name)
    const lane = match && lanes.get(Number(match[1] ?? 1))
    const matches = artifacts.filter(
      (artifact) => artifact.name === name && uiArtifactMatches(lane, artifact, true)
    )
    ensure(
      matches.length === 1,
      `run ${entry.runId}, artifact ${name}: expected one appearance archive from the latest passing lane attempt, found ${matches.length}; capture fresh evidence if it is missing, expired, or stale`
    )
    return matches[0]
  })
  return loadVerifiedProofArchives(entry, selected)
}

function captureState(name, prefix) {
  if (name.startsWith(`${prefix}-`)) {
    return /^(?:light|dark)-(?:regular|narrow)-(.+)$/.exec(name.slice(prefix.length + 1))?.[1]
  }
}

export function screenCases(proof, plan, surface, surfaces = plan.surfaces) {
  const { prefix, spec, platform } = surface
  const tests = proof.tests.filter((test) => test.spec === spec)
  const specSurfaces = surfaces.filter((candidate) => candidate.spec === spec)
  const images = []
  const states = new Set()
  for (const image of proof.images.values()) {
    if (image.spec !== spec) {
      continue
    }
    const state = captureState(image.name, prefix)
    if (state) {
      const matching = specSurfaces.filter((candidate) =>
        captureState(image.name, candidate.prefix)
      )
      ensure(
        matching.length <= 1,
        `ambiguous capture ${image.name} in ${spec}; matches ${matching.map(({ prefix }) => prefix).join(', ')}`
      )
      images.push(image)
      states.add(state)
    }
  }
  for (const theme of ['light', 'dark']) {
    for (const width of ['regular', 'narrow']) {
      const label = `${prefix}-${theme}-${width}-populated`
      ensure(
        images.some(({ name }) => name === label),
        `missing ${label}`
      )
    }
  }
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
  const left = decode(before)
  const right = decode(after)
  return left.width !== right.width || left.height !== right.height || !left.data.equals(right.data)
}
