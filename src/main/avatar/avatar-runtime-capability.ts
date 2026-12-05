import { AVATAR_RUNTIME_CAPABILITY } from '../../shared/avatar/avatar-capability'

let hostsAvatar = false

/** Startup marks this host as the one that runs the avatar, whether or not it is switched on. */
export function setHostsAvatarRuntime(hosts: boolean): void {
  hostsAvatar = hosts
}

/** `avatar.v1` on the host that runs the avatar, so clients show its pane and switch; nothing elsewhere. */
export function avatarRuntimeCapabilities(): (typeof AVATAR_RUNTIME_CAPABILITY)[] {
  return hostsAvatar ? [AVATAR_RUNTIME_CAPABILITY] : []
}
