// Drives one render-check scene on a running Android emulator: installs the APK built from
// `render-check/<scene>.entry.tsx`, follows `render-check/<scene>.steps.json`, checks what the
// accessibility tree says before each capture, and writes the screenshots and trees to <out-dir>.
// CI only (mobile-native-render-check.yml); it needs adb and a booted emulator.
//
// usage: node scripts/native-render-check.mjs <scene> <apk> <out-dir>

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'com.zpyoung.quirky.mobile'
const APP_NAME = 'Quirky'
const DUMP = '/sdcard/render-check.xml'
const [scene, apk, outDir] = process.argv.slice(2)
if (!scene || !apk || !outDir) {
  throw new Error('usage: node scripts/native-render-check.mjs <scene> <apk> <out-dir>')
}
const steps = JSON.parse(
  readFileSync(
    join(fileURLToPath(new URL('../render-check', import.meta.url)), `${scene}.steps.json`),
    'utf8'
  )
)
mkdirSync(outDir, { recursive: true })

const adb = (...args) => execFileSync('adb', args, { maxBuffer: 64 * 1024 * 1024 })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decode(value) {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
    if (name.startsWith('#x')) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16))
    }
    if (name.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(name.slice(1), 10))
    }
    return ENTITIES[name] ?? whole
  })
}

/** The window's accessibility tree, retried because a dump taken mid-frame fails. */
async function tree() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      adb('shell', 'uiautomator', 'dump', DUMP)
      const xml = adb('exec-out', 'cat', DUMP).toString('utf8')
      const nodes = [...xml.matchAll(/<node\b([^>]*?)\/?>/g)].map((match) => {
        const attrs = Object.fromEntries(
          [...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [
            key,
            decode(value)
          ])
        )
        const [left, top, right, bottom] = (attrs.bounds ?? '').match(/-?\d+/g)?.map(Number) ?? []
        return {
          text: attrs.text ?? '',
          label: attrs['content-desc'] ?? '',
          // a control scrolled out of its list stays in the tree, with its edges reversed
          center: right > left && bottom > top ? [(left + right) / 2, (top + bottom) / 2] : null
        }
      })
      return { xml, nodes }
    } catch (error) {
      if (attempt === 4) {
        throw error
      }
      await sleep(500)
    }
  }
  throw new Error('unreachable')
}

const isNamed = (node, wanted) => node.text === wanted || node.label === wanted
const shows = (nodes, wanted) => nodes.some((node) => isNamed(node, wanted))
const canTap = (nodes, wanted) => nodes.some((node) => isNamed(node, wanted) && node.center)

function screen() {
  const [width, height] = /(\d+)x(\d+)/
    .exec(adb('shell', 'wm', 'size').toString())
    .slice(1)
    .map(Number)
  return { width, height }
}

function scroll({ up = false } = {}) {
  const { width, height } = screen()
  adb(
    'shell',
    'input',
    'swipe',
    String(width / 2),
    String(height * (up ? 0.4 : 0.7)),
    String(width / 2),
    String(height * (up ? 0.7 : 0.4)),
    '400'
  )
}

function tapAt([x, y]) {
  adb('shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y)))
}

/** Closes Android's dialog about another app that hung, which covers the scene. This app's own would
 *  be a finding, so it stays. */
function closeOtherAppDialog(nodes) {
  const close = nodes.find((node) => isNamed(node, 'Close app') && node.center)
  const hung = nodes
    .map(({ text }) => /^(.+) isn't responding$/.exec(text)?.[1])
    .find((name) => name !== undefined)
  if (close && hung && hung !== APP_NAME && hung !== PACKAGE) {
    console.log(`closed the dialog about ${hung}`)
    tapAt(close.center)
  }
}

/** Waits for every string to be on screen, scrolling down a step at a time when allowed. */
async function waitFor(wanted, { scrolls = 0, timeoutMs = 60_000, found = shows } = {}) {
  const deadline = Date.now() + timeoutMs
  let scrolled = 0
  for (;;) {
    const current = await tree()
    const missing = wanted.filter((text) => !found(current.nodes, text))
    if (missing.length === 0) {
      return current
    }
    if (Date.now() > deadline) {
      throw new Error(`not on screen: ${JSON.stringify(missing)}`)
    }
    closeOtherAppDialog(current.nodes)
    if (scrolled < scrolls) {
      scroll()
      scrolled += 1
    }
    await sleep(1_000)
  }
}

async function tap(label, scrolls) {
  const current = await waitFor([label], { scrolls, found: canTap })
  const target = current.nodes.find((node) => isNamed(node, label) && node.center)
  tapAt(target.center)
  await sleep(1_000)
}

async function capture(name, current) {
  writeFileSync(join(outDir, `${name}.png`), adb('exec-out', 'screencap', '-p'))
  writeFileSync(join(outDir, `${name}.xml`), current.xml)
  console.log(`captured ${name}`)
}

// a slow emulator's launcher can stop responding; this comes too late for one that already has
adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1')
adb('install', '-r', apk)
adb('shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1')
try {
  for (const [index, step] of steps.entries()) {
    console.log(`step ${String(index + 1)}: ${JSON.stringify(step)}`)
    for (let times = step.scrollUp ?? 0; times > 0; times -= 1) {
      scroll({ up: true })
      await sleep(500)
    }
    if (step.tap) {
      await tap(step.tap, step.scrolls ?? 0)
    }
    if (step.clear) {
      await tap(step.clear.field, 0)
      adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END')
      adb('shell', 'input', 'keyevent', ...Array(step.clear.count).fill('KEYCODE_DEL'))
    }
    if (step.type) {
      adb('shell', 'input', 'text', step.type.replaceAll(' ', '%s'))
      await sleep(500)
    }
    if (step.scroll) {
      scroll()
      await sleep(500)
    }
    const current = await waitFor(step.expect ?? [], { scrolls: step.expectScrolls ?? 0 })
    const present = (step.absent ?? []).filter((text) => shows(current.nodes, text))
    if (present.length > 0) {
      throw new Error(`should not be on screen: ${JSON.stringify(present)}`)
    }
    if (step.capture) {
      await capture(step.capture, current)
    }
  }
  console.log(`native render check ${scene} passed`)
} catch (error) {
  const current = await tree().catch(() => ({ xml: '' }))
  writeFileSync(join(outDir, 'failure.png'), adb('exec-out', 'screencap', '-p'))
  writeFileSync(join(outDir, 'failure.xml'), current.xml)
  throw error
}
