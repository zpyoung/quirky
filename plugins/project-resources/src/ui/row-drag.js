/** Calls `drop` with the row the pointer was over and whether it was in that row's upper half. */
export function dragToReorder(grip, row, drop) {
  grip.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) {
      return
    }
    const target = ({ clientX, clientY }) => {
      const over = document.elementFromPoint(clientX, clientY)?.closest('[data-resource]')
      if (!over || over === row || over.parentNode !== row.parentNode) {
        return null
      }
      const { top, height } = over.getBoundingClientRect()
      return { over, before: clientY < top + height / 2 }
    }
    let marked = null
    const mark = (next) => {
      marked?.over.classList.remove('drop-before', 'drop-after')
      marked = next
      marked?.over.classList.add(marked.before ? 'drop-before' : 'drop-after')
    }
    grip.setPointerCapture(event.pointerId)
    row.classList.add('moving')
    grip.onpointermove = (pointer) => mark(target(pointer))
    grip.onpointerup = (pointer) => {
      const found = target(pointer)
      if (found) {
        drop(found.over.dataset.resource, found.before)
      }
    }
    grip.onlostpointercapture = () => {
      row.classList.remove('moving')
      mark(null)
      grip.onpointermove = grip.onpointerup = grip.onlostpointercapture = null
    }
  })
}
