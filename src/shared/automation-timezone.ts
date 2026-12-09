/** Whether Intl knows the zone; a schedule stored in an unknown one runs on the host's clock. */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

export function unknownTimeZoneMessage(timeZone: string): string {
  return `Unknown time zone ${JSON.stringify(timeZone)}; use an IANA name like America/New_York.`
}
