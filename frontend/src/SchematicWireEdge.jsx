import React, { memo } from 'react'
import { BaseEdge, Position, getSmoothStepPath } from 'reactflow'

const directions = {
  [Position.Left]: [-1, 0], [Position.Right]: [1, 0],
  [Position.Top]: [0, -1], [Position.Bottom]: [0, 1],
}

function fanOut(x, y, side, lane = 0) {
  if (!lane || !directions[side]) return { x, y, path: '' }
  const [dx, dy] = directions[side]
  const forward = 19 + Math.abs(lane) * 2
  const sideways = lane * 8
  const endX = x + dx * forward + Math.abs(dy) * sideways
  const endY = y + dy * forward + Math.abs(dx) * sideways
  return { x: endX, y: endY, path: `M ${x} ${y} Q ${x + dx * 9} ${y + dy * 9} ${endX} ${endY}` }
}

export default memo(function SchematicWireEdge({
  sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, pathOptions, data, ...edgeProps
}) {
  const start = fanOut(sourceX, sourceY, sourcePosition, data?.wireLanes?.source)
  const end = fanOut(targetX, targetY, targetPosition, data?.wireLanes?.target)
  const [middle] = getSmoothStepPath({ sourceX: start.x, sourceY: start.y, targetX: end.x, targetY: end.y,
    sourcePosition, targetPosition, borderRadius: pathOptions?.borderRadius ?? 12, offset: pathOptions?.offset ?? 16 })
  return <BaseEdge {...edgeProps} path={`${start.path} ${middle} ${end.path}`} />
})
