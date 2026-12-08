/** Runs one method on a host and returns its result; throws on a failed result. */
export type AvatarItemActionRunner = (
  hostId: string,
  method: string,
  params: unknown
) => Promise<unknown>

export type AvatarItemAnswer = { optionId?: string; text?: string }

/** Why an item's action couldn't be built from what it names or from the answer given. */
export class AvatarItemActionError extends Error {
  constructor(
    readonly reason: string,
    message: string
  ) {
    super(message)
    this.name = 'AvatarItemActionError'
  }
}
