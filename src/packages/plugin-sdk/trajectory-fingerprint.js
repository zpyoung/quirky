import { createHash, createHmac } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { canonicalEffectInput } from './effect-receipts.js'

const INPUT_CHARACTERS = 256 * 1024
const INPUT_DEPTH = 64

export function trajectoryFingerprint(key, kind, value) {
  return createHmac('sha256', key)
    .update(JSON.stringify([kind, value]))
    .digest('hex')
}

export function textDigest(text) {
  return createHash('sha256').update(text).digest('hex')
}

export function trajectoryCallDigest(key, callId) {
  return trajectoryFingerprint(key, 'call', callId).slice(0, 24)
}

export function trajectoryKeyDigest(key) {
  return trajectoryFingerprint(key, 'key', '').slice(0, 24)
}

export function trajectoryFileFingerprint(key, folder, file) {
  const absolute = resolve(folder, file)
  const inside = relative(folder, absolute)
  const isOutside = inside === '..' || inside.startsWith('../') || isAbsolute(inside)
  return trajectoryFingerprint(key, 'file', isOutside ? absolute : inside)
}

/** Whether an input is short and shallow enough to be worth the agent's time. A cycle never is. */
function isBounded(value) {
  let left = INPUT_CHARACTERS
  const fits = (entry, depth) => {
    left -= typeof entry === 'string' ? entry.length + 1 : 1
    if (left < 0 || depth > INPUT_DEPTH) {
      return false
    }
    if (typeof entry !== 'object' || entry === null) {
      return true
    }
    const inner = Array.isArray(entry) ? entry : Object.entries(entry).flat()
    return inner.length <= left && inner.every((item) => fits(item, depth + 1))
  }
  return fits(value, 0)
}

export function trajectoryInputFingerprint(key, input) {
  if (input === undefined) {
    return { unknown: 'not_reported' }
  }
  if (!isBounded(input)) {
    return { unknown: 'input_too_large' }
  }
  try {
    return trajectoryFingerprint(key, 'tool-input', canonicalEffectInput(input))
  } catch {
    return { unknown: 'input_not_json' }
  }
}
