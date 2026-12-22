import { quotePosixShell } from '../../../../shared/shell-argument-quoting'
import { venvInterpreterSegments } from '../../../../shared/notebook-venv-location'

/** Install's command as a shell line to copy; Install itself spawns without a shell. */
export function ipykernelInstallCommand(python: string): string {
  return `${quotePosixShell(python)} -m pip install -U ipykernel`
}

/** Creating the notebook's venv as a shell line to copy, mirroring `createVirtualEnvironment`. */
export function venvSetupCommand(python: string, venvParent: string): string {
  const venv = `${venvParent.replace(/\/$/, '')}/.venv`
  const interpreter = [venv, ...venvInterpreterSegments()].join('/')
  const create = `${quotePosixShell(python)} -m venv ${quotePosixShell(venv)}`
  return `${create} && ${ipykernelInstallCommand(interpreter)}`
}
