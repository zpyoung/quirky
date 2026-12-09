import type { AvatarBotVerbPort } from '../avatar/avatar-gate-bots'

let bound: AvatarBotVerbPort | null = null

/** Bots startup binds the avatar's bot verbs here; null while bots aren't running. */
export function bindAvatarBotVerbs(port: AvatarBotVerbPort | null): void {
  bound = port
}

/** The avatar gate's port to its bot verbs. It refuses until bots have started. */
export const avatarBotVerbs: AvatarBotVerbPort = {
  run: (verb, args, context) =>
    bound === null
      ? Promise.reject(new Error('Bots are not running on this host.'))
      : bound.run(verb, args, context)
}
