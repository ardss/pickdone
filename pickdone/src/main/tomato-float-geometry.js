/**
 * Pure geometry and screen-area helpers for the Pomodoro floating window.
 * Extracted from tomato-float.js so hit-testing and drag clamping stay modular and unit-testable.
 */
const { screen } = require('electron')

/** Hit-test pure function: whether the cursor is over the bottom card strip, or the whole window when expanded */
function isInsideHit (cursor, bounds, open, cardH) {
  const inX = cursor.x >= bounds.x && cursor.x <= bounds.x + bounds.width
  if (!inX) return false
  if (open) return cursor.y >= bounds.y && cursor.y <= bounds.y + bounds.height
  return cursor.y >= bounds.y + bounds.height - cardH && cursor.y <= bounds.y + bounds.height
}

/** Drag clamp pure function: collapsed clamps the visible card strip inside workArea; expanded keeps >=50px visible */
function clampDrag (x, y, h, open, area, winW = 240, cardH = 86) {
  const topPad = open ? 0 : (h - cardH)
  const yMax = open ? area.y + area.height - Math.min(h, 50) : area.y + area.height - h
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - Math.min(winW, 100))),
    y: Math.max(area.y - topPad, Math.min(y, yMax))
  }
}

/** Union rectangle of all displays' work areas; used to constrain drag positions */
function workAreaUnion () {
  try {
    const displays = screen.getAllDisplays()
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const d of displays) {
      const wa = d.workArea
      x0 = Math.min(x0, wa.x); y0 = Math.min(y0, wa.y)
      x1 = Math.max(x1, wa.x + wa.width); y1 = Math.max(y1, wa.y + wa.height)
    }
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
  } catch (e) {
    const wa = screen.getPrimaryDisplay().workArea
    return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }
  }
}

module.exports = { isInsideHit, clampDrag, workAreaUnion }
