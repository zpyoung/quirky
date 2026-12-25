/** Puts values in the places a sentence leaves for them. */
export const filled = (text, values = {}) =>
  text.replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token)
