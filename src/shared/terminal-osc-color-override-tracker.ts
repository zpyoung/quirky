import {
  findOscTerminatorStart,
  type TerminalOscColorQueryReplyColors
} from './terminal-osc-color-reply'
import { MAX_TERMINAL_APPEARANCE_OSC_CHARS } from './terminal-osc-appearance-query'
import {
  parseXColorSpec,
  terminalViewRgbToCssHex,
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  type TerminalViewRgb
} from './terminal-view-attributes'

// Why a bound: a torn OSC is held across reads, and a runaway one must not grow forever.
const MAX_PENDING_OSC_CHARS = 256

type ColorSlot = 'foreground' | 'background' | 'cursor'

// OSC 10/11 stack extra params onto consecutive slots, as xterm does: `OSC 10;fg;bg`.
const SET_SLOTS: Record<string, readonly ColorSlot[]> = {
  '10': ['foreground', 'background', 'cursor'],
  '11': ['background', 'cursor'],
  '12': ['cursor']
}
const RESET_SLOTS: Record<string, ColorSlot> = {
  '110': 'foreground',
  '111': 'background',
  '112': 'cursor'
}

/** Cheap prefilter so non-colour OSCs (titles, hyperlinks) are never sliced. */
function mayBeColorOsc(input: string, start: number, appearance: boolean): boolean {
  const first = input[start]
  const second = input[start + 1]
  return first === '1'
    ? second === '0' || second === '1' || (appearance && second === '2')
    : appearance && first === '4' && second === ';'
}

/**
 * Mirrors what an app set with OSC 10/11 (and cleared with OSC 110/111) on one terminal,
 * so the PTY owner reports the colours the viewer is actually painting. A theme change
 * drops them, as a viewer's own theme apply does.
 */
export class TerminalOscColorOverrideTracker {
  private pending = ''
  private overrides: TerminalOscColorQueryReplyColors = {}
  private overridesBase: string | null = null
  private cursor: TerminalViewRgb | null = null
  private palette: Map<number, TerminalViewRgb> | undefined

  constructor(private readonly appearance = false) {}

  /** `currentBase` is read only when an app sets a colour. */
  scan(data: string, currentBase: () => TerminalOscColorQueryReplyColors): void {
    const input = this.pending + data
    this.pending = ''
    let offset = input.indexOf('\x1b]')
    while (offset !== -1) {
      const bodyStart = offset + 2
      const terminator = findOscTerminatorStart(input, bodyStart)
      const isBel = input[terminator] === '\x07'
      if (terminator === -1 || (!isBel && terminator === input.length - 1)) {
        const tail = input.slice(offset)
        const limit = this.appearance ? MAX_TERMINAL_APPEARANCE_OSC_CHARS : MAX_PENDING_OSC_CHARS
        this.pending = tail.length <= limit ? tail : ''
        return
      }
      if (
        (isBel || input[terminator + 1] === '\\') &&
        mayBeColorOsc(input, bodyStart, this.appearance)
      ) {
        this.apply(input.slice(bodyStart, terminator), currentBase)
      }
      offset = input.indexOf('\x1b]', isBel ? terminator + 1 : terminator)
    }
    if (input.endsWith('\x1b')) {
      this.pending = '\x1b'
    }
  }

  resolve(base: TerminalOscColorQueryReplyColors): TerminalOscColorQueryReplyColors {
    if (this.overridesBase !== null && this.overridesBase !== baseKey(base)) {
      this.overrides = {}
      this.cursor = null
      this.palette?.clear()
      this.overridesBase = null
    }
    return this.overrides.foreground || this.overrides.background
      ? { ...base, ...this.overrides }
      : base
  }

  cursorColor(): TerminalViewRgb | null {
    return this.cursor
  }

  paletteColor(index: number): TerminalViewRgb | undefined {
    return this.palette?.get(index)
  }

  private apply(body: string, currentBase: () => TerminalOscColorQueryReplyColors): void {
    const [ident = '', ...params] = body.split(';')
    if (this.appearance && (ident === '4' || ident === '104')) {
      this.applyPalette(ident, params)
      return
    }
    const reset = RESET_SLOTS[ident]
    if (reset === 'cursor') {
      this.cursor = null
      return
    }
    if (reset) {
      const { foreground, background } = this.overrides
      this.overrides = {
        ...(reset !== 'foreground' && foreground ? { foreground } : {}),
        ...(reset !== 'background' && background ? { background } : {})
      }
      return
    }
    const slots = SET_SLOTS[ident]
    if (!slots) {
      return
    }
    for (const [index, slot] of slots.entries()) {
      if (slot === 'cursor' && !this.appearance) {
        continue
      }
      const rgb = params[index] === undefined ? null : parseXColorSpec(params[index])
      if (rgb) {
        const base = currentBase()
        this.resolve(base)
        if (slot === 'cursor') {
          this.cursor = rgb
        } else {
          this.overrides[slot] = terminalViewRgbToCssHex(rgb)
        }
        this.overridesBase = baseKey(base)
      }
    }
  }

  private applyPalette(ident: string, params: readonly string[]): void {
    if (ident === '104') {
      if (params.length === 0 || (params.length === 1 && params[0] === '')) {
        this.palette?.clear()
        return
      }
      for (const param of params) {
        if (/^\d+$/u.test(param)) {
          this.palette?.delete(Number(param))
        }
      }
      return
    }
    for (let i = 0; i + 1 < params.length; i += 2) {
      const index = /^\d+$/u.test(params[i]) ? Number(params[i]) : -1
      if (index >= 0 && index < TERMINAL_VIEW_ANSI_COLOR_COUNT) {
        const rgb = parseXColorSpec(params[i + 1])
        if (rgb) {
          ;(this.palette ??= new Map()).set(index, rgb)
        }
      }
    }
  }
}

function baseKey(colors: TerminalOscColorQueryReplyColors): string {
  return `${colors.foreground ?? ''}\n${colors.background ?? ''}`
}
