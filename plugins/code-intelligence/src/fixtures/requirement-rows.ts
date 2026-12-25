import { button, find, itemNamed, settled } from './explorer-panel'

/** The requirements that the System Explorer panel lists, as a person reads and opens them. */
export const section = () => find<HTMLElement>('#requirements')
export const hints = () => find('#requirements .hints').textContent
export const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('#requirements .row')].find(({ textContent }) =>
    textContent.startsWith(name)
  )!
export const rows = () =>
  [...document.querySelectorAll('#requirements .row')].map((node) =>
    [...node.querySelectorAll('.name, .about')].map(({ textContent }) => textContent)
  )
export const detailOf = (name: string) => rowOf(name).nextElementSibling!.textContent

/** The proof of an open row, by the name of each line. */
export const proofOf = (name: string) =>
  Object.fromEntries(
    [...rowOf(name).nextElementSibling!.querySelectorAll('.proof dt')].map((term) => [
      term.textContent,
      term.nextElementSibling!.textContent
    ])
  )

export async function click(name: string) {
  button(name).click()
  await settled()
}

export async function openRow(name: string) {
  rowOf(name).click()
  await settled()
}

export async function show(filter: string) {
  const select = find<HTMLSelectElement>('#requirements .filter')
  select.value = filter
  select.dispatchEvent(new Event('change'))
  await settled()
}

export async function clickItem(name: string) {
  itemNamed(name).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await settled()
}
