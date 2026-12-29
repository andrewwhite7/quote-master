/** Size a notes field to its text so a long note stays readable without an inner scroll. */
export function fitTextarea(el: EventTarget | HTMLTextAreaElement | null | undefined) {
  const node = el instanceof HTMLTextAreaElement ? el : null
  if (!node) return
  node.style.height = 'auto'
  node.style.height = `${node.scrollHeight}px`
  // border-box height includes the border, so one pass can still leave a clipped line.
  if (node.scrollHeight > node.clientHeight) {
    node.style.height = `${node.scrollHeight + (node.scrollHeight - node.clientHeight)}px`
  }
}
