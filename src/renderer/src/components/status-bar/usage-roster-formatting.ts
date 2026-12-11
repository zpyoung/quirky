// Pure formatting for the consolidated Usage roster, split out so it can be unit
// tested without pulling in React / UI dependencies.

export function formatPlanLabel(
  planType: string | null | undefined,
  provider?: string
): string | null {
  const trimmed = planType?.trim()
  if (!trimmed || trimmed.toLowerCase() === 'unknown') {
    return null
  }
  if (provider === 'claude') {
    const tier = trimmed.toLowerCase().replace(/[\s-]+/g, '_')
    if (tier === 'max_5x') {
      return 'Max'
    }
    if (tier === 'max_20x') {
      return 'Ultra'
    }
  }
  return trimmed
    .split(/[\s_-]+/)
    .map((word) => {
      const normalized = word.toLowerCase()
      return normalized === 'chatgpt'
        ? 'ChatGPT'
        : normalized.charAt(0).toUpperCase() + normalized.slice(1)
    })
    .join(' ')
}

// Mirrors barColor's 60/80 thresholds so the number matches its bar; neutral
// inherits the foreground color (STYLEGUIDE: color reserved for state).
export function usageTextColorClass(usedPercent: number): string {
  if (usedPercent >= 80) {
    return 'text-destructive'
  }
  if (usedPercent >= 60) {
    return 'text-status-warning-foreground'
  }
  return 'text-foreground'
}
