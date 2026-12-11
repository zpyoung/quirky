import {
  getPtyOwnerHostColors,
  resolvePtyOwnerColorQueryColors
} from './pty-owner-color-query-colors'
import type { PtyStartupIngressIntent } from './pty-startup-ingress-intent'
import { TerminalOscColorOverrideTracker } from './terminal-osc-color-override-tracker'
import {
  cssColorToOscRgb,
  terminalOscColorQueryReply,
  terminalOscColorQueryReplies,
  type TerminalOscColorQueryReplyColors,
  type TerminalOscColorQuerySlot
} from './terminal-osc-color-reply'
import {
  SPECIAL_COLOR_OSC,
  terminalAppearanceSet,
  type TerminalAppearanceEntry
} from './terminal-osc-appearance-query'
import {
  formatXColorRgbSpec,
  parseXColorSpec,
  terminalColorSchemeReport
} from './terminal-view-attributes'

/** What one PTY's owner reports for OSC 10/11: the theme, with anything the app set on top. */
export class PtyOwnerColorQueryReplies {
  private readonly overrides: TerminalOscColorOverrideTracker

  constructor(
    private readonly intent: PtyStartupIngressIntent | undefined,
    private readonly resolveHostColors: () => TerminalOscColorQueryReplyColors | null = getPtyOwnerHostColors
  ) {
    this.overrides = new TerminalOscColorOverrideTracker(this.ownsAppearance)
  }

  get ownsAppearance(): boolean {
    return this.intent?.launcherColors !== undefined
  }

  /** Every byte the PTY emits, so app-set colours are seen in stream order. */
  observe(data: string): void {
    this.overrides.scan(data, () => this.themeColors())
  }

  replies(slots: readonly TerminalOscColorQuerySlot[]): readonly string[] {
    return terminalOscColorQueryReplies(this.overrides.resolve(this.themeColors()), slots) ?? []
  }

  answerAppearance(
    entries: readonly TerminalAppearanceEntry[],
    deliver: (reply: string) => boolean
  ): string {
    let forwarded = ''
    let replying = true
    for (const entry of entries) {
      if (entry.spec !== '?') {
        const set = terminalAppearanceSet(entry)
        this.observe(set)
        forwarded += set
      } else if (replying) {
        const reply = this.appearanceReply(entry)
        if (reply && !deliver(reply)) {
          replying = false
        }
      }
    }
    return forwarded
  }

  colorSchemeReply(): string | null {
    const colors = this.overrides.resolve(this.themeColors())
    const foreground = parseXColorSpec(cssColorToOscRgb(colors.foreground) ?? '')
    const background = parseXColorSpec(cssColorToOscRgb(colors.background) ?? '')
    return foreground && background ? terminalColorSchemeReport(foreground, background) : null
  }

  private appearanceReply(entry: TerminalAppearanceEntry): string | null {
    const attrs = this.intent?.launcherAttributes
    if (entry.kind === 'palette') {
      const rgb = this.overrides.paletteColor(entry.index) ?? attrs?.ansi[entry.index]
      return rgb ? `\x1b]4;${entry.index};${formatXColorRgbSpec(rgb)}\x1b\\` : null
    }
    if (entry.slot === 'cursor') {
      const rgb = this.overrides.cursorColor() ?? attrs?.cursor
      return rgb ? `\x1b]${SPECIAL_COLOR_OSC.cursor};${formatXColorRgbSpec(rgb)}\x1b\\` : null
    }
    return terminalOscColorQueryReply(
      this.overrides.resolve(this.themeColors()),
      entry.slot === 'foreground' ? 10 : 11
    )
  }

  private themeColors(): TerminalOscColorQueryReplyColors {
    return (
      this.intent?.launcherColors ??
      resolvePtyOwnerColorQueryColors(this.resolveHostColors(), this.intent?.colors)
    )
  }
}
