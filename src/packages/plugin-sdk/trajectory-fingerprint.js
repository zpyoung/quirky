import { createHash, createHmac } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'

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

/** JSON with sorted keys, or null once it is too long or too deep to be worth the agent's time. */
function boundedJson(value) {
  let left = INPUT_CHARACTERS
  const parts = []
  const add = (part) => {
    left -= part.length
    parts.push(part)
  }
  const addText = (text) => {
    left -= text.length
    if (left >= 0) {
      parts.push(JSON.stringify(text))
    }
  }
  const visit = (entry, depth) => {
    if (left < 0 || depth > INPUT_DEPTH) {
      left = -1
    } else if (typeof entry === 'string') {
      addText(entry)
    } else if (typeof entry !== 'object' || entry === null) {
      add(String(JSON.stringify(entry)))
    } else if (Array.isArray(entry)) {
      add('[')
      for (const item of entry) {
        visit(item, depth + 1)
        add(',')
        if (left < 0) {
          return
        }
      }
      add(']')
    } else {
      const names = Object.keys(entry)
      if (names.length > left) {
        left = -1
        return
      }
      add('{')
      for (const name of names.sort()) {
        addText(name)
        add(':')
        visit(entry[name], depth + 1)
        add(',')
        if (left < 0) {
          return
        }
      }
      add('}')
    }
  }
  visit(value, 0)
  return left < 0 ? null : parts.join('')
}

export function trajectoryInputFingerprint(key, input) {
  if (input === undefined) {
    return { unknown: 'not_reported' }
  }
  const json = boundedJson(input)
  return json === null
    ? { unknown: 'input_too_large' }
    : trajectoryFingerprint(key, 'tool-input', json)
}
