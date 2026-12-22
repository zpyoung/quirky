/**
 * The platform of the machine *rendering* the board, as opposed to the machine
 * executing a pty, whose platform decides byte encodings.
 */
export function readDashboardClientPlatform(): NodeJS.Platform {
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  return userAgent.includes('Mac') ? 'darwin' : 'linux'
}
