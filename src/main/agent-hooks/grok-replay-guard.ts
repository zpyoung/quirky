export function buildPosixGrokReplayGuardLines(): string[] {
  return [
    // Why: Grok imports vendor hooks; only its native hook may report the event as Grok.
    'if [ -n "$GROK_HOOK_EVENT" ]; then',
    '  exit 0',
    'fi'
  ]
}
