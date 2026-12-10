// A quirkyd's browser engine is a Quirky app it starts without pairing; quirkyd is the caller on its socket.
let launchedAsBrowserEngineSidecar = false

export function markBrowserEngineSidecarLaunch(): void {
  launchedAsBrowserEngineSidecar = true
}

/** True in a quirkyd's browser engine, whose runtime calls come from that quirkyd, not from agents. */
export function isBrowserEngineSidecarLaunch(): boolean {
  return launchedAsBrowserEngineSidecar
}
