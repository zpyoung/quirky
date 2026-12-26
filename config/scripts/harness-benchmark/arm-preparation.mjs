import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { adapterFor, roleOf } from './arms/arm-registry.mjs'
import { digestOf } from './run-records-v1.ts'
import { toMicros } from './task-corpus.mjs'

async function isProgram(file) {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

async function findProgram(name, searchPath) {
  for (const folder of searchPath.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(folder, name)
    if (await isProgram(candidate)) {
      return candidate
    }
  }
  return null
}

async function fileSha256(file) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

/** Finds and identifies the program, or says why this arm cannot run. */
async function inspectArm({ arm, adapter, selection, options }) {
  if (!adapter) {
    return { unavailable: 'adapter-missing' }
  }
  const isLive = adapter.evidence === 'live'
  if (isLive && !options.live) {
    return { unavailable: 'live-disabled' }
  }
  if (!selection) {
    return { unavailable: 'model-not-chosen' }
  }
  const named = options.binaries[arm.harness]
  const program = named
    ? path.resolve(named)
    : await findProgram(adapter.program, options.environment.PATH)
  if (!program || !(await isProgram(program))) {
    return { unavailable: 'binary-missing' }
  }
  const versions = await adapter.readVersion(program, options.environment)
  if (!versions) {
    return { unavailable: 'version-unreadable' }
  }
  const binary = await realpath(program)
  const found = { binary, binarySha256: await fileSha256(binary), ...versions }
  const signInFolder = options.signInFolders[arm.harness]
  if (!isLive) {
    return found
  }
  if (!signInFolder) {
    return { ...found, unavailable: 'sign-in-folder-missing' }
  }
  if (options.confinement === 'none') {
    return { ...found, unavailable: 'confinement-missing' }
  }
  return { ...found, signInFolder: await realpath(signInFolder) }
}

const NO_PRICES = {
  microsPerMillionInput: null,
  microsPerMillionCachedInput: null,
  microsPerMillionOutput: null
}

function costAssumptions(source, prices) {
  if (source !== 'price-table') {
    return { source, ...NO_PRICES }
  }
  return prices
    ? {
        source,
        microsPerMillionInput: toMicros(prices.input),
        microsPerMillionCachedInput: toMicros(prices.cachedInput),
        microsPerMillionOutput: toMicros(prices.output)
      }
    : { source: 'none', ...NO_PRICES }
}

/**
 * Settles everything about an arm before any attempt starts.
 *
 * @param {object} options `{ live, binaries, signInFolders, prices, environment, confinement, tools }`
 */
export async function prepareArm(arm, options) {
  const adapter = adapterFor(arm.harness)
  const selection = arm.selection ?? adapter?.selection ?? null
  const prices = options.prices[arm.harness] ?? null
  const found = await inspectArm({ arm, adapter, selection, options })
  const description = adapter?.describe({ tools: options.tools }) ?? {
    extensionSet: [],
    tools: [],
    settings: {},
    costSource: 'none'
  }
  const configuration = {
    // No adapter has shown nothing at all, so its arm can never count as live evidence.
    evidence: adapter?.evidence ?? 'synthetic',
    harness: arm.harness,
    adapterVersion: adapter?.adapterVersion ?? 0,
    harnessVersion: found.harnessVersion ?? null,
    engineVersion: found.engineVersion ?? null,
    binarySha256: found.binarySha256 ?? null,
    platform: `${process.platform}-${process.arch}`,
    extensionSet: description.extensionSet,
    model: selection?.model ?? null,
    effort: selection?.effort ?? null,
    tools: description.tools,
    settings: description.settings,
    confinement: options.confinement,
    costAssumptions: costAssumptions(description.costSource, prices)
  }
  return {
    adapter,
    selection,
    prices,
    binary: found.binary ?? null,
    signInFolder: found.signInFolder ?? null,
    unavailable: found.unavailable ?? null,
    exported: {
      armId: arm.armId,
      role: roleOf(arm.harness),
      configurationDigest: digestOf(configuration),
      configuration
    }
  }
}
