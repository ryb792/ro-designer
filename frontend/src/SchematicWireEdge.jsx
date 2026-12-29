import React, { memo } from 'react'
import { BaseEdge, getSmoothStepPath } from 'reactflow'

export default memo(function SchematicWireEdge({
  sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, pathOptions, data, ...edgeProps
}) {
  const route = data?.wireRoute
  if (route) {
    const { stroke, strokeWidth = 2 } = edgeProps.style || {}
    return <>
      <BaseEdge {...edgeProps} path={route.path} />
      {route.bridgePath && <g fill="none" pointerEvents="none" aria-hidden="true">
        <path className="schematic-wire-bridge-halo" d={route.bridgePath} strokeWidth={strokeWidth + 3} />
        <path className="schematic-wire-bridge" d={route.bridgePath} stroke={stroke} strokeWidth={strokeWidth} />
      </g>}
    </>
  }
  const [path] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY,
    sourcePosition, targetPosition, borderRadius: pathOptions?.borderRadius ?? 12, offset: pathOptions?.offset ?? 16 })
  return <BaseEdge {...edgeProps} path={path} />
})
