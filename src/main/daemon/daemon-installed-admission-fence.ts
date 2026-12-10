let readAdmission: (() => boolean) | undefined

/** The reader follows the installed daemon and its existing retirement fence. */
export function bindDaemonTerminalAdmission(reader: () => boolean): void {
  readAdmission = reader
}

/** Query the local fence without loading the terminal provider or its emulator. */
export function isDaemonTerminalAdmissionClosed(): boolean {
  return readAdmission?.() ?? false
}
