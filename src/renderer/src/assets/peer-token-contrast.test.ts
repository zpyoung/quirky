import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  contrastRatio,
  parseCssRgbColor,
  type RgbaColor
} from '../../../shared/terminal-title-contrast'

const mainCss = fs.readFileSync(new URL('./main.css', import.meta.url), 'utf8')
const coloringCss = fs.readFileSync(
  new URL('./fork-native-chat-coloring.css', import.meta.url),
  'utf8'
)

function getCssRuleBody(css: string, selector: string): string {
  const ruleMarker = css.indexOf(`\n${selector} {`)
  expect(ruleMarker).toBeGreaterThanOrEqual(0)

  const bodyStart = css.indexOf('{', ruleMarker + 1) + 1
  return css.slice(bodyStart, css.indexOf('\n}', bodyStart))
}

function readToken(block: string, name: string): RgbaColor {
  const match = block.match(new RegExp(`(?:^|\\s)${name}:\\s*([^;]+);`))
  expect(match, `missing ${name} declaration`).not.toBeNull()
  const raw = match![1].trim()
  const color = parseCssRgbColor(raw)
  expect(color, `could not parse ${name} value "${raw}"`).not.toBeNull()
  return color!
}

function toLinear(channel: number): number {
  const normalized = channel / 255
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

function toOklab(rgb: RgbaColor): [number, number, number] {
  const r = toLinear(rgb.r)
  const g = toLinear(rgb.g)
  const b = toLinear(rgb.b)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

function oklabDistance(a: RgbaColor, b: RgbaColor): number {
  const [l1, a1, b1] = toOklab(a)
  const [l2, a2, b2] = toOklab(b)
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2)
}

const MODES = {
  light: {
    block: getCssRuleBody(mainCss, ':root'),
    toolBlock: getCssRuleBody(coloringCss, ':root')
  },
  dark: {
    block: getCssRuleBody(mainCss, '.dark'),
    toolBlock: getCssRuleBody(coloringCss, '.dark')
  }
}

const PEER_TOKENS = Array.from({ length: 8 }, (_, index) => `--peer-${index + 1}`)
const TOOL_TOKENS = ['--tool-read', '--tool-write', '--tool-exec', '--tool-search', '--tool-net']
const SURFACES = ['--card', '--background']

// 3:1 is the non-text UI bar; names render at text-xs but always beside the swatch, so the name
// itself never relies on the hue to be read.
const MIN_CONTRAST = 3
// oklab distance below ~0.04 reads as the same color at swatch size.
const MIN_DISTANCE = 0.04

describe('peer token palette', () => {
  for (const [mode, { block, toolBlock }] of Object.entries(MODES)) {
    describe(mode, () => {
      for (const token of PEER_TOKENS) {
        for (const surface of SURFACES) {
          it(`${token} clears ${MIN_CONTRAST}:1 against ${surface}`, () => {
            const ratio = contrastRatio(readToken(block, token), readToken(block, surface))
            expect(ratio, `${token} on ${surface}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
              MIN_CONTRAST
            )
          })
        }
      }

      it('keeps all eight peers and the tool hues pairwise distinguishable', () => {
        const colors = [
          ...PEER_TOKENS.map((token) => ({ token, color: readToken(block, token) })),
          ...TOOL_TOKENS.map((token) => ({ token, color: readToken(toolBlock, token) }))
        ]
        for (let i = 0; i < colors.length; i += 1) {
          for (let j = i + 1; j < colors.length; j += 1) {
            if (!colors[i].token.startsWith('--peer') && !colors[j].token.startsWith('--peer')) {
              continue
            }
            const distance = oklabDistance(colors[i].color, colors[j].color)
            expect(
              distance,
              `${colors[i].token} vs ${colors[j].token}: ${distance.toFixed(3)}`
            ).toBeGreaterThanOrEqual(MIN_DISTANCE)
          }
        }
      })
    })
  }
})
