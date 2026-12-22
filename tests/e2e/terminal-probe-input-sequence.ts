export function buildFreshShellProbeInputSequence(command: string): readonly string[] {
  return [command]
}

export function buildSettledShellProbeInputSequence(command: string): readonly string[] {
  return ['\x03\x15', command]
}
