export function getForkAgentLaunchPlatform(args: {
  repo: { connectionId?: string | null } | null | undefined
  worktreePath?: string | null
}): NodeJS.Platform | undefined {
  if (args.repo?.connectionId) {
    return 'linux'
  }
  return undefined
}
