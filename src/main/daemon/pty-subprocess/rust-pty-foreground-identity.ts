type ProcessIdentity = { pid: number; startIdentity: number }
type NativeForegroundIdentity = {
  incarnation: number
  root: ProcessIdentity
  process: ProcessIdentity
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isProcessIdentity(value: unknown): value is ProcessIdentity {
  return (
    typeof value === 'object' &&
    value !== null &&
    'pid' in value &&
    isPositiveSafeInteger(value.pid) &&
    'startIdentity' in value &&
    isPositiveSafeInteger(value.startIdentity)
  )
}

export function readNativeForegroundIdentity(value: unknown): NativeForegroundIdentity | null {
  return typeof value === 'object' &&
    value !== null &&
    'incarnation' in value &&
    isPositiveSafeInteger(value.incarnation) &&
    'root' in value &&
    isProcessIdentity(value.root) &&
    'process' in value &&
    isProcessIdentity(value.process)
    ? { incarnation: value.incarnation, root: value.root, process: value.process }
    : null
}

export function sameNativeForegroundIdentity(
  expected: NativeForegroundIdentity,
  observed: NativeForegroundIdentity | null
): boolean {
  return (
    observed !== null &&
    expected.incarnation === observed.incarnation &&
    expected.root.pid === observed.root.pid &&
    expected.root.startIdentity === observed.root.startIdentity &&
    expected.process.pid === observed.process.pid &&
    expected.process.startIdentity === observed.process.startIdentity
  )
}
