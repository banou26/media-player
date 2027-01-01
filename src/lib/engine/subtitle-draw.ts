export type DrawBox = { x: number, y: number, width: number, height: number }

/** The text as the page breaks it into lines, at a line break or where it wraps. A canvas breaks none. */
export const shownLines = (text: Text) => {
  const range = text.ownerDocument.createRange()
  const starts = [0]
  let top = Infinity
  for (let at = 0; at < text.length; at++) {
    range.setStart(text, at)
    range.setEnd(text, at + 1)
    const rect = range.getClientRects()[0]
    if (!rect) continue
    if (rect.top - top > rect.height / 2) starts.push(at)
    top = rect.top
  }
  return starts.map((start, index) => text.data.slice(start, starts[index + 1]).trim())
}

/**
 * Draws simple-mode DOM cue lines onto a canvas at their scaled position, their layer filling `box`. On a phone
 * held upright the layer is far higher than the film. The lines keep their shape then, and are as low in the film as in the layer.
 */
export const drawSimpleCueBox = (
  context: CanvasRenderingContext2D,
  box: DrawBox,
  layerRect: DOMRect,
  cueBox: HTMLElement,
) => {
  const scaleX = box.width / layerRect.width
  const scaleY = Math.max(scaleX, box.height / layerRect.height)
  const whole = cueBox.getBoundingClientRect()
  const span = layerRect.height - whole.height
  const top = span > 0
    ? box.y + (box.height - whole.height * scaleY) * (whole.top - layerRect.top) / span
    : box.y
  for (const cue of cueBox.querySelectorAll<HTMLElement>('.subtitle-cue-line')) {
    if (!cue.textContent?.trim()) continue
    const rect = cue.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const style = getComputedStyle(cue)
    // the smaller scale: a line fits its box in a film of any shape
    const fontSize = Math.max(10, parseFloat(style.fontSize || '16') * scaleX)
    const x = box.x + (rect.left - layerRect.left) * scaleX
    const y = top + (rect.top - whole.top) * scaleY
    const width = rect.width * scaleX
    const height = rect.height * scaleY
    context.save()
    context.fillStyle = style.backgroundColor || 'rgba(0, 0, 0, 0.75)'
    context.fillRect(x, y, width, height)
    context.font = `${fontSize}px ${style.fontFamily || 'sans-serif'}`
    context.fillStyle = style.color || '#ffffff'
    context.direction = style.direction as CanvasDirection
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.shadowColor = 'rgba(0, 0, 0, 0.9)'
    context.shadowBlur = Math.max(1, 2 * scaleY)
    const first = cue.firstChild
    const lines = first instanceof Text ? shownLines(first) : [cue.textContent.trim()]
    lines.forEach((line, index) => {
      context.fillText(line, x + width / 2, y + height * (index + 0.5) / lines.length, Math.max(1, width - 8 * scaleX))
    })
    context.restore()
  }
}
