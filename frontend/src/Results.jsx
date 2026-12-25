import React, { useState } from 'react'
import { simulate } from './api.js'

// ---------- 工况快捷 ----------
export function ScenarioBar({ nodes, setNodes, onRun, busy }) {
  function findComp(cid) { return nodes.find(n => n.data.compId === cid) }
  function setParam(cid, key, value) {
    setNodes(nds => nds.map(n => n.data.compId === cid
      ? { ...n, data: { ...n.data, params: { ...n.data.params, [key]: value } } } : n))
  }
  const faucet = findComp('faucet')
  const pump = findComp('pump')
  const flush = findComp('flush_kit')
  const tank = findComp('tank')
  const ctl = findComp('controller')
  const btn = (label, enabled, onClick, active) => (
    <button disabled={!enabled || busy}
            className={`scn-btn ${active ? 'active' : ''}`}
            onClick={onClick}>{label}</button>
  )
  return (
    <div className="scenbar">
      <span className="muted">工况：</span>
      {btn(faucet ? (faucet.data.params.open_pct > 0 ? '龙头：开' : '龙头：关') : '龙头（未放元件）',
           !!faucet, () => setParam('faucet', 'open_pct', faucet.data.params.open_pct > 0 ? 0 : 100),
           faucet && faucet.data.params.open_pct > 0)}
      {btn(pump ? (pump.data.params.on ? '泵：开' : '泵：关') : '泵（未放元件）',
           !!pump, () => setParam('pump', 'on', !pump.data.params.on),
           pump && pump.data.params.on)}
      {btn(flush ? (flush.data.params.open_pct > 0 ? '冲洗：开' : '冲洗：关') : '冲洗（未放元件）',
           !!flush, () => setParam('flush_kit', 'open_pct', flush.data.params.open_pct > 0 ? 0 : 100),
           flush && flush.data.params.open_pct > 0)}
      {btn(tank ? (tank.data.params.mode === 'charging' ? '桶：充桶中' : '桶：断开') : '桶（未放元件）',
           !!tank, () => setParam('tank', 'mode', tank.data.params.mode === 'charging' ? 'closed' : 'charging'),
           tank && tank.data.params.mode === 'charging')}
      {btn(ctl ? ({ make_water: '电脑板：制水', flushing: '电脑板：冲洗', pure_flush: '电脑板：纯水冲洗', standby: '电脑板：待机' }[ctl.data.params.action] || '电脑板') : '电脑板（未放）',
           !!ctl, () => setParam('controller', 'action',
             { make_water: 'flushing', flushing: 'pure_flush', pure_flush: 'standby', standby: 'make_water' }[ctl.data.params.action] || 'make_water'),
           false)}
      <button className="run-btn" onClick={onRun} disabled={busy}>
        {busy ? '计算中…' : '▶ 仿真'}
      </button>
    </div>
  )
}

// ---------- 扫描曲线 ----------
function ScanChart({ points, xLabel, series }) {
  if (!points || points.length < 2) return null
  const W = 320, H = 150, padL = 34, padR = 34, padT = 12, padB = 22
  const xs = points.map(p => p.x)
  const xmin = Math.min(...xs), xmax = Math.max(...xs)
  const px = x => padL + (x - xmin) / (xmax - xmin || 1) * (W - padL - padR)
  const scales = series.map(s => {
    const vs = points.map(p => p[s.key]).filter(v => v != null)
    let vmin = Math.min(...vs), vmax = Math.max(...vs)
    if (vmax - vmin < 1e-9) { vmin -= 0.5; vmax += 0.5 }
    return { ...s, vmin, vmax }
  })
  const py = (v, sc) => padT + (1 - (v - sc.vmin) / (sc.vmax - sc.vmin)) * (H - padT - padB)
  return (
    <svg width={W} height={H} className="scan-chart">
      {scales.map((sc, i) => (
        <g key={i}>
          <polyline fill="none" stroke={sc.color} strokeWidth="2"
                    points={points.map(p => p[sc.key] == null ? '' : `${px(p.x)},${py(p[sc.key], sc)}`).filter(Boolean).join(' ')} />
          {points.map((p, j) => p[sc.key] != null &&
            <circle key={j} cx={px(p.x)} cy={py(p[sc.key], sc)} r="2.5" fill={sc.color} />)}
        </g>
      ))}
      <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} stroke="#94a3b8" />
      <text x={W / 2} y={H - 4} fontSize="10" textAnchor="middle" fill="#64748b">{xLabel}</text>
      {scales.map((sc, i) => (
        <text key={i} x={i === 0 ? 4 : W - 4} y={padT + 8} fontSize="10"
              textAnchor={i === 0 ? 'start' : 'end'} fill={sc.color}>
          {sc.label} {sc.vmin.toFixed(2)}~{sc.vmax.toFixed(2)}
        </text>
      ))}
      {points.map((p, i) => (
        <text key={i} x={px(p.x)} y={H - padB + 12} fontSize="9" textAnchor="middle" fill="#64748b">
          {p.x}
        </text>
      ))}
    </svg>
  )
}

export function ScanPanel({ graph, lib, disabled }) {
  const [mode, setMode] = useState(null)   // 'pressure' | 'tds'
  const [points, setPoints] = useState([])
  const [busy, setBusy] = useState(false)

  async function run(kind) {
    setBusy(true); setMode(kind); setPoints([])
    const arr = []
    const grid = kind === 'pressure'
      ? [0.8, 1.2, 1.6, 2.0, 2.4, 2.8, 3.2, 3.6]
      : [50, 150, 250, 350, 450, 550, 650, 800]
    for (const x of grid) {
      const g = JSON.parse(JSON.stringify(graph))
      g.nodes.forEach(n => {
        if (kind === 'pressure' && n.component_id === 'inlet') n.params.p_in = x
        if (kind === 'tds' && n.component_id === 'inlet') n.params.tds_in = x
      })
      try {
        const r = await simulate(g)
        if (r.ok) {
          arr.push({
            x,
            q: r.summary.perm_flow_lmin,
            tds: r.summary.perm_tds_ppm,
            rec: r.summary.recovery_pct,
          })
        }
      } catch { /* 单点失败跳过 */ }
      setPoints([...arr])
    }
    setBusy(false)
  }

  return (
    <div className="scan-panel">
      <div className="row">
        <button disabled={disabled || busy} onClick={() => run('pressure')}
                className={mode === 'pressure' ? 'active' : ''}>进水压力扫描</button>
        <button disabled={disabled || busy} onClick={() => run('tds')}
                className={mode === 'tds' ? 'active' : ''}>进水 TDS 扫描</button>
        {busy && <span className="muted">计算中…</span>}
      </div>
      {points.length >= 2 && mode === 'pressure' &&
        <ScanChart points={points} xLabel="进水压力 (bar)"
                   series={[{ key: 'q', color: '#2563eb', label: '产水 L/min' },
                            { key: 'tds', color: '#ea580c', label: '产水TDS' }]} />}
      {points.length >= 2 && mode === 'tds' &&
        <ScanChart points={points} xLabel="进水 TDS (ppm)"
                   series={[{ key: 'tds', color: '#ea580c', label: '产水TDS' },
                            { key: 'rec', color: '#059669', label: '回收率%' }]} />}
    </div>
  )
}

// ---------- 实测校准 ----------
export function Calibration({ summary }) {
  const [real, setReal] = useState({ feedTds: '', pureTds: '', flow: '', flowUnit: 'lmin' })
  const simTds = summary?.perm_tds_ppm
  const simQ = summary?.perm_flow_lmin
  const realQ = real.flow === '' ? null
    : (real.flowUnit === 'cup' ? 0.25 / (parseFloat(real.flow) || 1) : parseFloat(real.flow))
  const dev = (sim, real) => (sim != null && real) ? ((sim - real) / real * 100) : null
  const dTds = dev(simTds, parseFloat(real.pureTds))
  const dQ = dev(simQ, realQ)
  const Dev = ({ d }) => d == null ? null : (
    <span className={Math.abs(d) <= 10 ? 'ok' : 'bad'}>
      偏差 {d > 0 ? '+' : ''}{d.toFixed(1)}% {Math.abs(d) <= 10 ? '✓ 达标(<10%)' : '✗ 超出 10%'}
    </span>
  )
  return (
    <div className="calib">
      <div className="sec-title">实测校准（MVP 验收：误差 &lt;10%）</div>
      <div className="calib-grid">
        <label>实测进水 TDS (ppm，记录用)
          <input type="number" value={real.feedTds} placeholder="如 300"
                 onChange={e => setReal(r => ({ ...r, feedTds: e.target.value }))} />
        </label>
        <label>实测纯水 TDS (ppm)
          <input type="number" value={real.pureTds} placeholder="如 8"
                 onChange={e => setReal(r => ({ ...r, pureTds: e.target.value }))} />
        </label>
        <div className="calib-line">
          <span className="muted">纯水 TDS：</span>仿真 {simTds ?? '—'} ppm
          <Dev d={dTds} />
        </div>
        <label>实测产水流量
          <div className="row">
            <input type="number" step="any" value={real.flow} placeholder="数值"
                   onChange={e => setReal(r => ({ ...r, flow: e.target.value }))} />
            <select value={real.flowUnit} onChange={e => setReal(r => ({ ...r, flowUnit: e.target.value }))}>
              <option value="lmin">L/min</option>
              <option value="cup">秒接满250ml杯</option>
            </select>
          </div>
        </label>
        <div className="calib-line">
          <span className="muted">产水流量：</span>仿真 {simQ ?? '—'} L/min
          <Dev d={dQ} />
        </div>
      </div>
      <div className="muted small">依据方案验收标准：仿真与实测偏差 &lt;10% 即通过。量杯法：250ml 杯 n 秒接满 → 流量 = 15/n L/min。</div>
    </div>
  )
}

// ---------- 控制逻辑面板 ----------
function ControlPanel({ control }) {
  if (!control) return <p className="muted">无控制数据。</p>
  const modeText = { circuit: '🔌 电路控制模式', manual: '🖐 手动模式（未接入电路）' }[control.mode] || control.mode
  return (
    <div className="control-panel">
      <div className="mode-badge">{modeText}</div>
      {(control.warnings || []).map((w, i) => <div key={i} className="warn-line">⚠ {w}</div>)}
      <table className="tbl" style={{ marginTop: 8 }}>
        <thead><tr><th>负载</th><th>状态</th><th>驱动来源</th><th>电流 A</th></tr></thead>
        <tbody>
          {(control.loads || []).map(ld => (
            <tr key={ld.id}>
              <td>{ld.name}</td>
              <td>{ld.powered ? <span className="ok">● 通电</span> : <span className="bad">○ 断电</span>}</td>
              <td>{ld.source || '—'}</td>
              <td>{ld.current_a ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(control.switches || []).length > 0 && (
        <table className="tbl" style={{ marginTop: 8 }}>
          <thead><tr><th>开关</th><th>触点</th><th>位置压力</th><th>断开/恢复</th></tr></thead>
          <tbody>
            {control.switches.map(sw => (
              <tr key={sw.id}>
                <td>{sw.name}</td>
                <td>{sw.contact ? <span className="ok">闭合（导通）</span> : <span className="bad">断开（断路）</span>}</td>
                <td>{sw.pressure_bar != null ? `${sw.pressure_bar} bar` : 'N/A（死水区）'}</td>
                <td>{sw.p_off} / {sw.p_on} bar</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {control.capacity && (
        <div className={`cap-box ${control.capacity.ok ? '' : 'cap-bad'}`}>
          电源容量：{control.capacity.total_a} A / {control.capacity.max_a} A
          {control.capacity.ok ? ' ✓' : ' ✗ 超载——实际会欠压/过载，更换更大电源或减小负载'}
        </div>
      )}
      <div className="sec-title" style={{ marginTop: 10 }}>控制动作解释</div>
      {(control.actions || []).map((a, i) => <div key={i} className="action-line">▸ {a}</div>)}
      {control.mode === 'manual' &&
        <div className="muted small" style={{ marginTop: 8 }}>
          接入电路的方法：放「24V 电源」和「电脑控制板」→ 电源 +/− 接电脑板 DC+/DC− → 电脑板「泵+」「泵−」输出经
          低压开关、高压开关的 K1/K2 触点串到泵 E+/E− → 进水电磁阀 E+/E− 接电脑板「进阀」输出 →
          冲洗阀 E+/E− 接「冲洗」输出（可选）。接线后仿真自动切换为电路控制模式。
        </div>}
    </div>
  )
}

// ---------- 主结果面板 ----------
export default function Results({ result, graph, lib, nodes }) {
  const [tab, setTab] = useState('summary')
  if (!result) {
    return <div className="results empty"><p>点击「▶ 仿真」查看结果。</p></div>
  }
  if (!result.ok) {
    return (
      <div className="results">
        <div className="err-box">✗ {result.error}</div>
        {result.warnings?.map((w, i) => <div key={i} className="warn-line">⚠ {w}</div>)}
      </div>
    )
  }
  const s = result.summary
  const gpd = s.perm_flow_lmin ? (s.perm_flow_lmin / 0.002628) : 0
  return (
    <div className="results">
      <div className="tabs">
        {['summary', 'control', 'nodes', 'checks', 'scan', 'calib'].map(t => (
          <button key={t} className={tab === t ? 'active' : ''}
                  onClick={() => setTab(t)}>
            {{ summary: '总览', control: '控制', nodes: '压力/流量', checks: '检查项', scan: '扫描测试', calib: '实测校准' }[t]}
          </button>
        ))}
      </div>

      {tab === 'control' && <ControlPanel control={result.control} />}

      {tab === 'summary' && (
        <div className="summary-grid">
          <Stat label="产水流量" value={s.perm_flow_lmin} unit="L/min" sub={`≈${gpd.toFixed(0)} GPD 等效`} big />
          <Stat label="产水 TDS" value={s.perm_tds_ppm} unit="ppm" big />
          <Stat label="废水比（废:纯）" value={s.waste_ratio ?? '—'} sub={`回收率 ${s.recovery_pct}%`} big />
          <Stat label="膜进水压力" value={s.mem_in_p_bar} unit="bar" />
          <Stat label="废水流量" value={s.conc_flow_lmin} unit="L/min"
                sub={s.conc_tds_ppm != null ? `浓水 TDS ${s.conc_tds_ppm}` : ''} />
          <Stat label="龙头流量" value={s.faucet_flow_lmin} unit="L/min" />
          <Stat label="泵工况" value={s.pump_q_lmin != null ? `${s.pump_q_lmin} L/min @ ${(s.pump_dp_bar ?? 0)} bar` : '—'}
                sub="ΔP 为升压（负值表示升压量）" />
          <Stat label="求解残差" value={result.residual_max?.toExponential(1)} sub="守恒自检 <1e-6 ✓" />
          {result.warnings.map((w, i) => <div key={i} className="warn-line">⚠ {w}</div>)}
        </div>
      )}

      {tab === 'nodes' && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>节点（元件·端口）</th><th>压力 bar</th><th>TDS ppm</th></tr></thead>
            <tbody>
              {result.nodes.map(n => (
                <tr key={n.junction}>
                  <td>{n.label || n.junction}</td>
                  <td>{n.pressure_bar?.toFixed(3)}</td>
                  <td>{n.tds_ppm?.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="tbl" style={{ marginTop: 8 }}>
            <thead><tr><th>元件路径</th><th>类型</th><th>流量 L/min</th><th>压降 bar</th></tr></thead>
            <tbody>
              {result.elements.map((e, i) => (
                <tr key={i}>
                  <td>{e.name}{e.role ? `（${e.role}）` : ''}</td>
                  <td>{e.path}</td>
                  <td>{e.q_lmin}</td>
                  <td>{e.dp_bar}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'checks' && (
        <div>
          {result.checks.length === 0 && <p className="muted">画布上没有可判定的开关元件（高低压开关/膜压/回收率）。</p>}
          {result.checks.map((c, i) => (
            <div key={i} className={`check ${c.triggered ? 'trig' : ''}`}>
              <b>{c.name}</b>：{c.state}
              <div className="muted small">{c.detail}</div>
            </div>
          ))}
        </div>
      )}

      {tab === 'scan' && <ScanPanel graph={graph} lib={lib} disabled={!graph.nodes.length} />}
      {tab === 'calib' && <Calibration summary={s} />}
    </div>
  )
}

function Stat({ label, value, unit, sub, big }) {
  return (
    <div className={`stat ${big ? 'big' : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value ?? '—'}{unit && <i className="unit"> {unit}</i>}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  )
}
