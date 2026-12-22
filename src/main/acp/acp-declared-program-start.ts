// The start gate of a plugin's ACP agent, kept beside its spec: a built-in's has none.

import type { DeclaredProgramStart } from '../runtime/structured-agent-declared-launch-check'
import type { AcpLaunchSpec } from './acp-launch-specs'

const pins = new WeakMap<AcpLaunchSpec, () => DeclaredProgramStart>()

export function noteDeclaredAcpProgramStart(
  spec: AcpLaunchSpec,
  pinStart: () => DeclaredProgramStart
): void {
  pins.set(spec, pinStart)
}

/** The gate for the approval behind `spec`'s arguments, so pin it where they are read. */
export function pinDeclaredAcpProgramStart(spec: AcpLaunchSpec): DeclaredProgramStart | undefined {
  return pins.get(spec)?.()
}
