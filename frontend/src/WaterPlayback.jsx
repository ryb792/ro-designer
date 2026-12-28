import React, { useEffect, useMemo, useState } from 'react'
import { assemblyEdgePaths, playbackMarks, sampleForPlayback, schematicEdgeFlows } from './schematicPlayback.js'
import './waterPlayback.css'

export default function WaterPlayback({ run, scope, hasWaterEdges, children }) {
  const isDynamic = run?.kind === 'dynamic'
  const samples = isDynamic ? run.result.samples : []
  const end = Math.max(0, samples.at(-1)?.time_s || 0)
  const paths = useMemo(() => assemblyEdgePaths(run?.graph), [run])
  const [playing, setPlaying] = useState(Boolean(run))
  const [demo, setDemo] = useState(false)
  const [time, setTime] = useState(0)

  useEffect(() => {
    setPlaying(Boolean(run))
    setDemo(false)
    setTime(0)
  }, [run?.id, scope])

  useEffect(() => {
    if (!playing || !isDynamic || end <= 0) return
    const speed = Math.max(1, end / 24)
    let timestamp = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      const elapsed = (now - timestamp) / 1000
      timestamp = now
      setTime(value => (value + elapsed * speed) % end)
    }, 125)
    return () => clearInterval(timer)
  }, [playing, isDynamic, end])

  const sample = isDynamic ? sampleForPlayback(samples, time) : null
  const describeEdges = edges => {
    if (run) return playbackMarks(schematicEdgeFlows(edges, run, sample, paths))
    return demo ? new Map(edges.filter(edge => !edge.data?.elec).map(edge => [edge.id, { direction: 1, speed: 0.55 }])) : null
  }

  return <>
    {hasWaterEdges && <div className="water-playback" aria-label="原理图水流播放">
      {run ? <>
        <button type="button" onClick={() => setPlaying(value => !value)}>{playing ? '暂停水流' : '播放水流'}</button>
        <span title={run.name}>仿真水流 · {run.name}</span>
        {isDynamic && end > 0 && <label className="playback-time">
          <span>仿真时间</span>
          <input type="range" aria-label="仿真水流时间" min={0} max={end} step={Math.min(0.1, end / 50)} value={time}
            onChange={event => { setPlaying(false); setTime(Number(event.target.value)) }} />
          <output>{Number(time.toFixed(1))} s / {Number(end.toFixed(1))} s</output>
        </label>}
      </> : <>
        <button type="button" aria-pressed={demo} onClick={() => setDemo(value => !value)}>{demo ? '停止路线演示' : '演示水路'}</button>
        <span>{demo ? '路线示意 · 沿连线方向' : '运行仿真后可播放实际水流'}</span>
      </>}
    </div>}
    {children({ edgeMarks: describeEdges, flowPlaying: run ? playing : demo, computedFlow: Boolean(run) })}
  </>
}
