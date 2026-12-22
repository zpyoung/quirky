export type CodexAccountSelectionTarget = {
  runtime?: 'host' | 'wsl'
}

/** Stable identifier for the selection lane a launch resolves its account from. */
export function getCodexSelectionLaneKey(): string {
  return 'host'
}
