/** Which task row is being dragged right now (native drag-and-drop).
 *
 *  dragover events cannot read dataTransfer (protected mode), so a drop target that wants to
 *  preview the drop — the Today time rail shows the task name in the hovered hour — has no other
 *  way to learn what is being dragged. TodoItem sets it on dragstart and clears it on dragend.
 *  Module-level state on purpose: it is read on every dragover, outside the reactive graph. */

let draggingTaskId = ''

export const setDraggingTask = id => { draggingTaskId = String(id || '') }
export const getDraggingTask = () => draggingTaskId
