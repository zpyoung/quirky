/** `quirky open` launches carry this so Quirky shows its window without taking the foreground. */
export const BACKGROUND_OPEN_ARG = '--quirky-background-open'

export function argvRequestsBackgroundOpen(argv: readonly string[]): boolean {
  return argv.includes(BACKGROUND_OPEN_ARG)
}
