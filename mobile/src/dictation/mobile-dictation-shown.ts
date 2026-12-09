// The one rule for where a dictation's controls live: in place on its session screen, or the floating pill.
export function mobileDictationShownOnScreen({
  ownedHere,
  inFront
}: {
  // This screen shows the session the dictation was started in.
  ownedHere: boolean
  // This screen is the one in front (no other screen pushed over it).
  inFront: boolean
}): boolean {
  return ownedHere && inFront
}
