import { describe, expect, it } from 'vitest'
import {
  isAvatarHomeFolderPath,
  isAvatarHomeGroupPath,
  withoutAvatarHomeFolders,
  withoutAvatarHomeGroups
} from './avatar-home-paths'

describe('avatar home paths', () => {
  it('recognises the home folder and its group, with or without a trailing slash', () => {
    expect(isAvatarHomeFolderPath('/profile/fork-avatar/home')).toBe(true)
    expect(isAvatarHomeFolderPath('/profile/fork-avatar/home/')).toBe(true)
    expect(isAvatarHomeGroupPath('/profile/fork-avatar')).toBe(true)
    expect(isAvatarHomeGroupPath('/profile/fork-avatar/')).toBe(true)
  })

  it('recognises bot homes and their group', () => {
    expect(isAvatarHomeFolderPath('/profile/fork-bots/homes/shepherd')).toBe(true)
    expect(isAvatarHomeGroupPath('/profile/fork-bots/homes/')).toBe(true)
    expect(isAvatarHomeFolderPath('/profile/my-fork-bots/homes/shepherd')).toBe(false)
    expect(isAvatarHomeFolderPath('/profile/fork-bots/homes/shepherd/memory')).toBe(false)
  })

  it('leaves look-alike user paths alone', () => {
    expect(isAvatarHomeFolderPath('/code/home')).toBe(false)
    expect(isAvatarHomeFolderPath('/profile/my-fork-avatar/home')).toBe(false)
    expect(isAvatarHomeGroupPath('/profile/not-fork-avatar')).toBe(false)
    expect(isAvatarHomeGroupPath(null)).toBe(false)
  })

  it('filters only the avatar entries from lists', () => {
    expect(
      withoutAvatarHomeFolders([{ folderPath: '/a/fork-avatar/home' }, { folderPath: '/a/b' }])
    ).toEqual([{ folderPath: '/a/b' }])
    expect(
      withoutAvatarHomeGroups([{ parentPath: '/a/fork-avatar' }, { parentPath: null }])
    ).toEqual([{ parentPath: null }])
  })
})
