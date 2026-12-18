import {
  LocalCliHostInfoSchema,
  type LocalCliBuildManifest,
  type LocalCliHandshake,
  type LocalCliHostInfo
} from '../../shared/local-modules/cli-build'

export type LocalCliTargetRequest = {
  /** Value of --instance when the user passed it. */
  instanceFlag?: string
  manifest: LocalCliBuildManifest
}

export type LocalCliHandshakeDecision =
  | { ok: true; instance: string; handshake: LocalCliHandshake }
  | { ok: false; reason: string }

function refuse(reason: string): LocalCliHandshakeDecision {
  return { ok: false, reason }
}

/** The instance a local build may talk to, or the reason it has none. */
export function resolveLocalCliTarget(
  request: LocalCliTargetRequest
): { ok: true; instance: string; explicitFlag: boolean } | { ok: false; reason: string } {
  const { instanceFlag, manifest } = request
  if (instanceFlag !== undefined && instanceFlag !== manifest.targetInstance) {
    return {
      ok: false,
      reason: `--instance ${instanceFlag} does not match this build's target ${manifest.targetInstance}.`
    }
  }
  return { ok: true, instance: manifest.targetInstance, explicitFlag: instanceFlag !== undefined }
}

/**
 * Decides whether a local CLI build may send commands to a host. Never falls back to another
 * instance: any mismatch refuses, and a host that is not a known isolated instance is only
 * reachable when the user named it with --instance.
 */
export function checkLocalCliHandshake(
  request: LocalCliTargetRequest,
  hostInfo: unknown,
  supportedProtocol: number
): LocalCliHandshakeDecision {
  const target = resolveLocalCliTarget(request)
  if (!target.ok) {
    return refuse(target.reason)
  }
  const host = LocalCliHostInfoSchema.safeParse(hostInfo)
  if (!host.success) {
    return refuse('The desktop host did not identify itself; refusing to run.')
  }
  return checkHost(request.manifest, target, host.data, supportedProtocol)
}

function checkHost(
  manifest: LocalCliBuildManifest,
  target: { instance: string; explicitFlag: boolean },
  host: LocalCliHostInfo,
  supportedProtocol: number
): LocalCliHandshakeDecision {
  if (host.instance !== target.instance) {
    return refuse(`Connected to ${host.instance}, but this build targets ${target.instance}.`)
  }
  if (host.protocol !== supportedProtocol || !manifest.protocols.includes(host.protocol)) {
    return refuse(
      `Host ${host.instance} speaks protocol ${host.protocol}; this build speaks ${manifest.protocols.join(', ')}. Use the installed quirky CLI.`
    )
  }
  if (host.isolated !== true && !target.explicitFlag) {
    return refuse(
      `Host ${host.instance} is not an isolated development instance. Pass --instance ${host.instance} to run against it.`
    )
  }
  return {
    ok: true,
    instance: host.instance,
    handshake: { buildId: manifest.buildId, protocol: host.protocol, instance: host.instance }
  }
}
