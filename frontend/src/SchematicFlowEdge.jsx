import React, { memo } from 'react'
import { BaseEdge, getSmoothStepPath } from 'reactflow'
import './schematicFlowEdge.css'

export default memo(function SchematicFlowEdge({
  sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, pathOptions, data, ...edgeProps
}) {
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
    borderRadius: pathOptions?.borderRadius ?? 12, offset: pathOptions?.offset ?? 16,
  })
  const direction = data?.playbackDirection
  const speed = data?.playbackSpeed
  const flowing = !data?.elec && (direction === 1 || direction === -1) && Number.isFinite(speed) && speed > 0
  return <>
    <BaseEdge {...edgeProps} path={path} labelX={labelX} labelY={labelY} />
    {flowing && <path d={path} className="schematic-flow-motion" data-flow-direction={direction}
      style={{ '--schematic-flow-duration': `${1.85 - 1.3 * Math.min(1, speed)}s` }}
      aria-hidden="true" focusable="false" />}
  </>
})
