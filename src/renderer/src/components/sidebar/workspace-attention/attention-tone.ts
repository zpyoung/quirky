import type React from 'react'

export type AttentionTone = 'amber' | 'red'

/** Amber while something waits, red once an agent failed; both pair with a label or count, never color alone. */
export function attentionToneClassName(tone: AttentionTone): string {
  return tone === 'red'
    ? 'border-[color-mix(in_srgb,var(--agent-failed)_30%,transparent)] bg-[color-mix(in_srgb,var(--agent-failed)_12%,transparent)] text-agent-failed'
    : 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
}

/** The same tones as inline style, for surfaces whose primitive does not accept color classes. */
export function attentionToneStyle(tone: AttentionTone): React.CSSProperties {
  return tone === 'red'
    ? {
        borderColor: 'color-mix(in srgb, var(--agent-failed) 30%, transparent)',
        backgroundColor: 'color-mix(in srgb, var(--agent-failed) 12%, transparent)',
        color: 'var(--agent-failed)'
      }
    : {
        borderColor: 'var(--status-warning-border)',
        backgroundColor: 'var(--status-warning-background)',
        color: 'var(--status-warning-foreground)'
      }
}
