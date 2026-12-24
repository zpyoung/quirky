import { isOrchestrationMutation } from '../../shared/orchestration-rpc-contract'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/protocol-version'
import { callRuntimeEnvironment as callPairedRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'

/** Carries the orchestration contract without changing the caller's RPC timeout. */
export function callRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  timeoutMs?: number,
  signal?: AbortSignal
): ReturnType<typeof callPairedRuntimeEnvironment> {
  const envelope = orchestrationEnvelope(method, params)
  if (envelope === undefined && signal === undefined) {
    return callPairedRuntimeEnvironment(userDataPath, selector, method, params, timeoutMs)
  }
  return callPairedRuntimeEnvironment(
    userDataPath,
    selector,
    method,
    params,
    timeoutMs,
    undefined,
    envelope,
    ...(signal === undefined ? [] : [{ signal }])
  )
}

/** Identifies mutations that need the orchestration contract on either transport. */
export function orchestrationEnvelope(method: string, params: unknown) {
  return isOrchestrationMutation(method, params)
    ? { orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION }
    : undefined
}
