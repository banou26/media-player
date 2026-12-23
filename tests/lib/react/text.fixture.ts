/** The left edge of the last `text` inside `element`'s text nodes, the same for a Latin word and a right to left run. */
export const leftOf = (element: Element, text: string) => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const at = walker.currentNode.textContent!.lastIndexOf(text)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(walker.currentNode, at)
    range.setEnd(walker.currentNode, at + text.length)
    return range.getBoundingClientRect().left
  }
  throw new Error(`no ${text} in ${element.textContent}`)
}
