export function definePlugin(definition) {
  if (typeof definition?.prepare !== 'function') {
    throw new TypeError('Expected a prepare function')
  }
  return definition
}
