export function ignoresRemoteSelection(commandPath: readonly string[]): boolean {
  return (
    commandPath[0] === 'account' ||
    commandPath[0] === 'dev' ||
    commandPath[0] === 'environment' ||
    commandPath.join(' ') === 'host list' ||
    commandPath.join(' ') === 'host rm' ||
    commandPath[0] === 'serve' ||
    (commandPath[0] === 'agent' && commandPath[1] === 'hooks') ||
    commandPath[0] === 'vm' ||
    commandPath[0] === 'agent-context' ||
    commandPath[0] === 'schema' ||
    commandPath.join(' ') === 'rpc list' ||
    commandPath[0] === 'profile' ||
    (commandPath[0] === 'skills' && ['install', 'update'].includes(commandPath[1] ?? ''))
  )
}
