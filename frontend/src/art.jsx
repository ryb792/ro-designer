// 元件拟物图形库
// 旧版图形：viewBox 120×80（左/右水口 y=40，顶/底口 x=60）
// v2 样稿（依真实照片）：viewBox 150×100（左/右水口 y=50，顶/底口 x=75）
import React from 'react'

const C = {
  metal: '#9ca3af', metalL: '#e5e7eb', metalD: '#6b7280',
  shell: '#f8fafc', edge: '#64748b',
  water: '#3b82f6', waterD: '#1d4ed8',
  copper: '#d97706', copperL: '#fbbf24',
  red: '#dc2626', pcb: '#10b981', pcbD: '#047857',
  tank: '#3b82f6', tankD: '#1e40af',
  dark: '#374151', black: '#1f2937', white: '#ffffff',
  glass: 'rgba(147,197,253,0.18)', glassEdge: '#60a5fa',
}

// ---- 样稿 v2 图形（依真实照片重画，150×100 坐标系）----
const V2 = {
  card: 'var(--card, #ffffff)',
  muted: 'var(--muted, #e8edf3)',
  s9: 'var(--viz-series-9, #94a3b8)',
  s1: 'var(--viz-series-1, #3b82f6)',
  s6: 'var(--viz-series-6, #f59e0b)',
  s7: 'var(--viz-series-7, #10b981)',
  fg: 'var(--foreground, #1e293b)',
}

function cartridgeV2(coreFill, coreStroke) {
  const c = V2
  return (
    <>
      <rect x="14" y="25" width="122" height="20" rx="6" fill={c.card} stroke={c.s9} strokeWidth="1.5"/>
      {[24, 34, 44, 54, 64, 74, 84, 94, 104, 114, 124].map(x => (
        <line key={x} x1={x} y1="28" x2={x} y2="42" stroke={c.s9} strokeWidth="0.8" opacity="0.6"/>
      ))}
      <rect x="52" y="45" width="46" height="48" rx="6" fill={c.muted} stroke={c.s9} strokeWidth="1.5"/>
      <rect x="58" y="51" width="34" height="36" rx="3" fill={coreFill} stroke={coreStroke} strokeWidth="1"/>
      {[65, 75, 85].map(x => (
        <line key={x} x1={x} y1="53" x2={x} y2="85" stroke={coreStroke} strokeWidth="0.8" opacity="0.45"/>
      ))}
      <rect x="46" y="93" width="10" height="4" rx="1" fill={c.s9} opacity="0.8"/>
      <rect x="94" y="93" width="10" height="4" rx="1" fill={c.s9} opacity="0.8"/>
    </>
  )
}

function roMemV2() {
  const c = V2
  return (
    <>
      <rect x="28" y="38" width="72" height="30" rx="14" fill={c.card} stroke={c.s9} strokeWidth="1.6"/>
      <rect x="100" y="33" width="34" height="40" rx="8" fill={c.muted} stroke={c.s9} strokeWidth="1.6"/>
      {[110, 117, 124, 131].map(x => (
        <line key={x} x1={x} y1="36" x2={x} y2="70" stroke={c.s9} strokeWidth="0.8" opacity="0.6"/>
      ))}
      <rect x="20" y="42" width="12" height="22" rx="4" fill={c.muted} stroke={c.s9} strokeWidth="1.3"/>
      <path d="M62 68v30" stroke={c.s9} strokeWidth="5" fill="none"/>
      <text x="62" y="48" textAnchor="middle" fontSize="11" fontWeight="500" fill={c.s1}>RO</text>
    </>
  )
}

function pumpV2() {
  const c = V2
  return (
    <>
      <rect x="16" y="36" width="118" height="28" rx="13" fill={c.dark}/>
      <rect x="16" y="36" width="118" height="28" rx="13" fill="none" stroke="#111827" strokeWidth="1.2"/>
      <circle cx="28" cy="42" r="1.8" fill="#9ca3af"/>
      <circle cx="28" cy="58" r="1.8" fill="#9ca3af"/>
      <circle cx="122" cy="42" r="1.8" fill="#9ca3af"/>
      <circle cx="122" cy="58" r="1.8" fill="#9ca3af"/>
      <ellipse cx="75" cy="50" rx="13" ry="8" fill="#111827"/>
      <circle cx="75" cy="50" r="3" fill="#fbbf24"/>
      <rect x="55" y="64" width="40" height="24" rx="3" fill={c.muted} stroke={c.s9} strokeWidth="1.3"/>
      <rect x="55" y="64" width="40" height="3" fill={c.s9}/>
      <rect x="55" y="85" width="40" height="3" fill={c.s9}/>
      <rect x="59" y="69" width="32" height="13" rx="1.5" fill={c.s6} opacity="0.9"/>
      <text x="75" y="78" textAnchor="middle" fontSize="7" fill={c.card}>EC-803</text>
      <path d="M92 88q10 6 6 11" fill="none" stroke="#dc2626" strokeWidth="2" strokeLinecap="round"/>
      <path d="M99 88q12 8 8 11" fill="none" stroke={c.fg} strokeWidth="2" strokeLinecap="round"/>
      <rect x="50" y="90" width="50" height="6" rx="2" fill="#111827"/>
      <rect x="44" y="95" width="12" height="4" rx="1.5" fill={c.s9} opacity="0.8"/>
      <rect x="94" y="95" width="12" height="4" rx="1.5" fill={c.s9} opacity="0.8"/>
    </>
  )
}

function tankV2() {
  const c = V2
  return (
    <>
      <rect x="86" y="8" width="12" height="12" fill={c.s6} stroke={c.s9} strokeWidth="1.2"/>
      <rect x="52" y="18" width="80" height="62" rx="18" fill={c.s1}/>
      <line x1="52" y1="44" x2="132" y2="44" stroke={c.card} strokeWidth="1.5" opacity="0.55"/>
      <rect x="68" y="52" width="48" height="18" rx="2" fill={c.card}/>
      <line x1="72" y1="58" x2="112" y2="58" stroke={c.muted} strokeWidth="1" opacity="0.5"/>
      <line x1="72" y1="63" x2="104" y2="63" stroke={c.muted} strokeWidth="1" opacity="0.5"/>
      <path d="M60 80h64l8 15H52z" fill={c.s9}/>
      {[76, 92, 108].map((x, i) => (
        <line key={i} x1={x} y1="82" x2={x + (i - 1) * 4} y2="94" stroke={c.card} strokeWidth="1" opacity="0.4"/>
      ))}
    </>
  )
}

function faucetV2() {
  const c = V2
  return (
    <g transform="translate(0,-7)">
      <rect x="80" y="48" width="14" height="52" rx="4" fill={c.muted} stroke={c.s9} strokeWidth="1.4"/>
      <path d="M87 52v-24q0-16 18-16t18 13v11" fill="none" stroke={c.s9} strokeWidth="11" strokeLinecap="round"/>
      <path d="M87 52v-24q0-16 18-16t18 13v11" fill="none" stroke={c.muted} strokeWidth="7" strokeLinecap="round"/>
      <rect x="116" y="34" width="9" height="12" rx="2" fill={c.card} stroke={c.s9} strokeWidth="1.1"/>
      <path d="M94 58l20-11" stroke={c.s9} strokeWidth="4" strokeLinecap="round" fill="none"/>
      <rect x="112" y="40" width="12" height="6" rx="2" fill={c.muted} stroke={c.s9} strokeWidth="1"/>
      <ellipse cx="87" cy="102" rx="20" ry="5" fill={c.muted} stroke={c.s9} strokeWidth="1.3"/>
    </g>
  )
}

function controllerV2() {
  const c = V2
  return (
    <>
      <rect x="24" y="20" width="116" height="64" rx="5" fill={c.s7}/>
      <rect x="24" y="20" width="116" height="64" rx="5" fill="none" stroke={c.fg} strokeWidth="0.8" opacity="0.3"/>
      <rect x="34" y="30" width="58" height="28" rx="3" fill={c.s1}/>
      <text x="63" y="49" textAnchor="middle" fontSize="13" fontFamily="monospace" fill={c.card}>8 8 : 8 8</text>
      <circle cx="106" cy="38" r="5" fill={c.s9}/>
      <circle cx="120" cy="38" r="5" fill={c.s9}/>
      <circle cx="106" cy="56" r="5" fill={c.s9}/>
      <circle cx="120" cy="56" r="5" fill={c.s9}/>
      <rect x="34" y="66" width="30" height="10" rx="1" fill={c.s9}/>
      <rect x="72" y="66" width="16" height="10" rx="1" fill={c.card} opacity="0.7"/>
    </>
  )
}

// 已按真实照片重画（150×100 坐标系）的元件
const V2_SET = new Set(['pp', 'udf', 'cto', 'uf', 'ro_mem', 'pump', 'tank', 'faucet', 'controller'])
const V2_ART = {
  pp: () => cartridgeV2('#ffffff', '#9ca3af'),
  udf: () => cartridgeV2('#4b5563', '#374151'),
  cto: () => cartridgeV2('#b45309', '#92400e'),
  uf: () => cartridgeV2('#e0f2fe', '#0e7490'),
  ro_mem: roMemV2,
  pump: pumpV2,
  tank: tankV2,
  faucet: faucetV2,
  controller: controllerV2,
}

const PIPE = { stroke: C.waterD, strokeWidth: 4, fill: 'none', strokeLinecap: 'round' }
const HIGHLIGHT = { fill: 'rgba(255,255,255,0.45)', stroke: 'none' }

function hx(x1, y1, x2, y2) {  // 一段水管
  return <path d={`M${x1} ${y1}L${x2} ${y2}`} {...PIPE} />
}

// 高光条（竖/横）：让圆柱/方块有体积感
function gloss(x, y, w, h, r = 2) {
  return <rect x={x} y={y} width={w} height={h} rx={r} {...HIGHLIGHT} />
}

// ---- 滤瓶（PP/UDF/CTO/UF）----
function cartridgeArt(color, fill) {
  return (
    <>
      {hx(8, 40, 42, 40)}{hx(78, 40, 112, 40)}
      <rect x="50" y="6" width="20" height="8" rx="1.5" fill={C.metal} stroke={C.metalD} strokeWidth="1" />
      <rect x="42" y="14" width="36" height="50" rx="5" fill={C.glass} stroke={C.glassEdge} strokeWidth="1.6" />
      <rect x="47" y="20" width="26" height="38" rx="3" fill={fill} stroke={color} strokeWidth="1.4" />
      {gloss(48, 21, 5, 36)}
      {/* 竖纹表现滤芯质地 */}
      {[53, 59, 65, 70].map(x => <line key={x} x1={x} y1="23" x2={x} y2="55" stroke={color} strokeWidth="0.8" opacity="0.5" />)}
    </>
  )
}

const ART = {
  inlet: () => (
    <>
      {hx(8, 40, 112, 40)}
      {/* 三通 + 球阀手柄 */}
      <rect x="46" y="28" width="28" height="24" rx="4" fill={C.copperL} stroke={C.copper} strokeWidth="1.6" />
      {gloss(49, 31, 6, 18)}
      <rect x="56" y="14" width="8" height="14" fill={C.copper} />
      <rect x="48" y="8" width="24" height="7" rx="3" fill={C.red} stroke="#b91c1c" strokeWidth="1" />
    </>
  ),
  regulator: () => (
    <>
      {hx(8, 40, 112, 40)}
      <rect x="42" y="26" width="36" height="28" rx="5" fill={C.metalL} stroke={C.metalD} strokeWidth="1.6" />
      {gloss(45, 29, 7, 22)}
      <path d="M52 40l8-8 8 8" fill="none" stroke={C.waterD} strokeWidth="2" />
      <rect x="54" y="16" width="12" height="10" rx="2" fill={C.metal} stroke={C.metalD} strokeWidth="1" />
      <line x1="60" y1="16" x2="60" y2="10" stroke={C.metalD} strokeWidth="2.5" />
    </>
  ),
  pp: () => cartridgeArt('#94a3b8', '#ffffff'),
  udf: () => cartridgeArt('#374151', '#4b5563'),
  cto: () => cartridgeArt('#92400e', '#b45309'),
  uf: () => cartridgeArt('#0e7490', '#e0f2fe'),
  t33: () => (
    <>
      {hx(8, 40, 32, 40)}{hx(88, 40, 112, 40)}
      <rect x="32" y="28" width="56" height="24" rx="10" fill="#e2e8f0" stroke={C.edge} strokeWidth="1.6" />
      <rect x="36" y="32" width="48" height="16" rx="7" fill="#475569" />
      {gloss(38, 33, 6, 14)}
      <text x="60" y="44" fontSize="9" textAnchor="middle" fill="#e2e8f0" fontWeight="700">T33</text>
    </>
  ),
  ro_mem: () => (
    <>
      <rect x="18" y="26" width="84" height="28" rx="13" fill={C.shell} stroke={C.edge} strokeWidth="1.8" />
      <rect x="18" y="26" width="16" height="28" rx="7" fill={C.tank} stroke={C.tankD} strokeWidth="1.4" />
      {gloss(22, 29, 6, 22, 3)}
      {gloss(40, 29, 34, 5, 2)}
      <text x="66" y="44" fontSize="11" textAnchor="middle" fill={C.tankD} fontWeight="800">RO</text>
      {hx(8, 40, 18, 40)}
      <path d="M60 54v18" {...PIPE} />
      <rect x="54" y="66" width="12" height="7" rx="2" fill={C.water} />
      {hx(102, 40, 112, 40)}
    </>
  ),
  pump: () => (
    <>
      <circle cx="34" cy="40" r="15" fill={C.black} stroke="#111827" strokeWidth="1.5" />
      <circle cx="34" cy="40" r="9" fill="none" stroke={C.metal} strokeWidth="1.5" />
      <circle cx="34" cy="40" r="3" fill={C.copperL} />
      <rect x="50" y="26" width="40" height="28" rx="4" fill={C.dark} stroke="#111827" strokeWidth="1.5" />
      {[56, 63, 70, 77, 84].map(x => <line key={x} x1={x} y1="29" x2={x} y2="51" stroke="#4b5563" strokeWidth="1.4" />)}
      <rect x="44" y="58" width="52" height="7" rx="2" fill={C.metalD} />
      {hx(8, 40, 19, 40)}{hx(90, 40, 112, 40)}
    </>
  ),
  ratio_valve: () => (
    <>
      {hx(8, 40, 44, 40)}{hx(76, 40, 112, 40)}
      <rect x="44" y="30" width="32" height="20" rx="3" fill={C.metalL} stroke={C.metalD} strokeWidth="1.5" />
      <circle cx="60" cy="40" r="4" fill={C.waterD} />
      <rect x="55" y="18" width="10" height="12" rx="2" fill={C.red} stroke="#b91c1c" strokeWidth="1" />
      <line x1="60" y1="18" x2="60" y2="12" stroke="#b91c1c" strokeWidth="2.5" />
      <line x1="56" y1="12" x2="64" y2="12" stroke="#b91c1c" strokeWidth="3" />
    </>
  ),
  flush_kit: () => (
    <>
      {hx(8, 40, 44, 40)}{hx(76, 40, 112, 40)}
      <rect x="44" y="26" width="32" height="28" rx="3" fill={C.dark} stroke="#111827" strokeWidth="1.4" />
      {[48, 54, 60, 66, 72].map(x => <line key={x} x1={x} y1="29" x2={x} y2="37" stroke={C.metal} strokeWidth="1.5" />)}
      <rect x="44" y="40" width="32" height="14" rx="2" fill={C.metalL} stroke={C.metalD} strokeWidth="1.2" />
    </>
  ),
  drain_outlet: () => (
    <>
      {hx(8, 40, 54, 40)}
      <path d="M50 23h22v39H50z" fill={C.metalL} stroke={C.metalD} strokeWidth="1.5" />
      <ellipse cx="61" cy="22" rx="15" ry="6" fill={C.dark} stroke={C.metalD} strokeWidth="1.5" />
      <path d="M46 59h30v7H46z" fill={C.metal} stroke={C.metalD} strokeWidth="1.5" />
      <path d="M61 32v18m-5-5 5 5 5-5" fill="none" stroke={C.waterD} strokeWidth="2" />
    </>
  ),
  check_valve: () => (
    <>
      {hx(8, 40, 44, 40)}{hx(76, 40, 112, 40)}
      <path d="M44 28h32v24h-32z" fill={C.white} stroke={C.edge} strokeWidth="1.6" />
      <path d="M50 34l14 6-14 6z" fill={C.water} stroke={C.waterD} strokeWidth="1" />
      <line x1="70" y1="32" x2="70" y2="48" stroke={C.edge} strokeWidth="2" />
    </>
  ),
  solenoid_inlet: () => (
    <>
      {hx(8, 40, 40, 40)}{hx(80, 40, 112, 40)}
      <rect x="40" y="22" width="40" height="18" rx="3" fill={C.black} stroke="#111827" strokeWidth="1.3" />
      {[45, 51, 57, 63, 69, 75].map(x => <line key={x} x1={x} y1="25" x2={x} y2="37" stroke={C.copperL} strokeWidth="1.6" />)}
      <rect x="46" y="40" width="28" height="14" rx="2" fill={C.metalL} stroke={C.metalD} strokeWidth="1.2" />
    </>
  ),
  tee: () => (
    <>
      {hx(8, 40, 112, 40)}
      <path d="M60 40v28" {...PIPE} />
      <circle cx="60" cy="40" r="7" fill={C.water} stroke={C.waterD} strokeWidth="1.2" />
    </>
  ),
  elbow: () => (
    <>
      <path d="M60 4v30" {...PIPE} />
      <path d="M60 34q0 6 6 6h44" {...PIPE} fill="none" />
      <circle cx="60" cy="40" r="7" fill={C.water} stroke={C.waterD} strokeWidth="1.2" />
    </>
  ),
  union: () => (
    <>
      {hx(8, 40, 112, 40)}
      <rect x="46" y="32" width="28" height="16" rx="3" fill={C.metalL} stroke={C.metalD} strokeWidth="1.5" />
      {gloss(49, 34, 5, 12)}
    </>
  ),
  reducer: () => (
    <>
      <path d="M8 33h40v14H8z" fill={C.water} />
      <path d="M8 33h40v14H8z" fill="none" stroke={C.waterD} strokeWidth="1.4" />
      <path d="M48 31l24 6v6l-24 6z" fill={C.water} opacity="0.85" />
      <path d="M72 37h40v6H72z" fill={C.water} />
      <path d="M72 37h40v6H72z" fill="none" stroke={C.waterD} strokeWidth="1.2" />
    </>
  ),
  ball_valve: () => (
    <>
      {hx(8, 40, 44, 40)}{hx(76, 40, 112, 40)}
      <circle cx="60" cy="40" r="14" fill={C.metalL} stroke={C.metalD} strokeWidth="1.6" />
      <circle cx="60" cy="40" r="6" fill={C.water} stroke={C.waterD} strokeWidth="1" />
      <rect x="56" y="16" width="8" height="12" fill={C.red} />
      <rect x="50" y="10" width="20" height="6" rx="2" fill={C.red} stroke="#b91c1c" strokeWidth="1" />
    </>
  ),
  pipe: () => (
    <>
      <path d="M8 40h104" {...PIPE} />
      <path d="M20 36.5h80" stroke={C.waterD} strokeWidth="1" opacity="0.6" />
    </>
  ),
  tank: () => (
    <>
      <rect x="55" y="4" width="10" height="10" fill={C.copperL} stroke={C.copper} strokeWidth="1.2" />
      <path d="M36 20q24-12 48 0v40q0 14-24 14t-24-14z" fill={C.tank} stroke={C.tankD} strokeWidth="1.8" />
      {gloss(43, 16, 9, 46, 4)}
      <path d="M60 22v44" stroke={C.tankD} strokeWidth="1.5" opacity="0.5" />
    </>
  ),
  faucet: () => (
    <>
      <rect x="38" y="62" width="44" height="8" rx="2" fill={C.metalL} stroke={C.metalD} strokeWidth="1.4" />
      <rect x="52" y="34" width="16" height="28" rx="3" fill={C.metal} stroke={C.metalD} strokeWidth="1.4" />
      <path d="M60 36q0-14 16-14t16 10v10" fill="none" stroke={C.metal} strokeWidth="9" strokeLinecap="round" />
      <path d="M60 36q0-14 16-14t16 10v10" fill="none" stroke={C.metalD} strokeWidth="1.5" />
      <rect x="48" y="28" width="24" height="6" rx="3" fill={C.copperL} stroke={C.copper} strokeWidth="1" />
      {gloss(54, 36, 4, 24, 2)}
    </>
  ),
  gauge: () => (
    <>
      {hx(8, 40, 40, 40)}
      <circle cx="68" cy="36" r="24" fill={C.white} stroke={C.edge} strokeWidth="2" />
      <circle cx="68" cy="36" r="19" fill="none" stroke="#cbd5e1" strokeWidth="1" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map(a => {
        const r1 = 15, r2 = 17.5, rad = a * Math.PI / 180
        return <line key={a} x1={68 + r1 * Math.cos(rad)} y1={36 + r1 * Math.sin(rad)}
                     x2={68 + r2 * Math.cos(rad)} y2={36 + r2 * Math.sin(rad)}
                     stroke={C.edge} strokeWidth="1.2" />
      })}
      <line x1="68" y1="36" x2="80" y2="26" stroke={C.red} strokeWidth="2" strokeLinecap="round" />
      <circle cx="68" cy="36" r="2.5" fill={C.dark} />
      <rect x="62" y="60" width="12" height="10" fill={C.metalL} stroke={C.metalD} strokeWidth="1" />
    </>
  ),
  tds_probe: () => (
    <>
      {hx(8, 40, 34, 40)}
      <rect x="34" y="30" width="40" height="20" rx="6" fill={C.black} stroke="#111827" strokeWidth="1.4" />
      <text x="54" y="44" fontSize="9" textAnchor="middle" fill="#34d399" fontWeight="700">TDS</text>
      <path d="M74 40h30" stroke={C.metalD} strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  high_switch: () => switchArt('高压'),
  low_switch: () => switchArt('低压'),
  controller: () => (
    <>
      <rect x="22" y="16" width="76" height="48" rx="4" fill={C.pcb} stroke={C.pcbD} strokeWidth="1.8" />
      <rect x="30" y="24" width="34" height="14" rx="2" fill={C.black} />
      <text x="47" y="34" fontSize="8" textAnchor="middle" fill="#34d399" fontFamily="monospace">300</text>
      <rect x="72" y="24" width="18" height="14" rx="2" fill={C.pcbD} stroke="#065f46" strokeWidth="1" />
      {[30, 38, 46, 54, 62, 70, 78, 86].map(x => <circle key={x} cx={x} cy="56" r="1.8" fill={C.copperL} />)}
      <rect x="28" y="44" width="14" height="8" rx="1" fill={C.black} opacity="0.6" />
      <rect x="50" y="44" width="14" height="8" rx="1" fill={C.black} opacity="0.6" />
    </>
  ),
  power: () => (
    <>
      <rect x="36" y="20" width="48" height="40" rx="6" fill={C.metalL} stroke={C.metalD} strokeWidth="1.8" />
      {gloss(40, 24, 7, 32, 3)}
      <text x="60" y="38" fontSize="11" textAnchor="middle" fill={C.dark} fontWeight="800">24V</text>
      <line x1="60" y1="44" x2="60" y2="50" stroke={C.edge} strokeWidth="1.5" />
      <circle cx="56" cy="54" r="2" fill={C.red} />
      <circle cx="64" cy="54" r="2" fill={C.black} />
      <path d="M84 36h66" fill="none" stroke={C.red} strokeWidth="2.5" strokeLinecap="round" />
      <path d="M84 44h66" fill="none" stroke={C.black} strokeWidth="2.5" strokeLinecap="round" />
    </>
  ),
  relay: () => (
    <>
      <rect x="38" y="22" width="44" height="36" rx="4" fill="#3b82f6" stroke={C.tankD} strokeWidth="1.8" />
      {gloss(42, 26, 7, 28, 3)}
      <text x="60" y="42" fontSize="9" textAnchor="middle" fill={C.white} fontWeight="700">24V</text>
      <rect x="46" y="14" width="6" height="8" fill={C.copper} />
      <rect x="68" y="14" width="6" height="8" fill={C.copper} />
      <rect x="42" y="58" width="6" height="8" fill={C.copper} />
      <rect x="72" y="58" width="6" height="8" fill={C.copper} />
    </>
  ),
  bracket: () => (
    <>
      <rect x="24" y="16" width="72" height="48" rx="3" fill="#e5e7eb" stroke={C.metalD} strokeWidth="1.6" />
      {[[32, 24], [88, 24], [32, 56], [88, 56]].map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r="4" fill={C.white} stroke={C.metalD} strokeWidth="1.2" />
          <line x1={x - 3} y1={y - 3} x2={x + 3} y2={y + 3} stroke={C.metalD} strokeWidth="1" />
          <line x1={x + 3} y1={y - 3} x2={x - 3} y2={y + 3} stroke={C.metalD} strokeWidth="1" />
        </g>
      ))}
      <rect x="40" y="34" width="40" height="12" rx="2" fill={C.metal} opacity="0.5" />
    </>
  ),
}

function switchArt(kind) {
  return (
    <>
      {hx(8, 40, 44, 40)}{hx(76, 40, 112, 40)}
      <rect x="44" y="26" width="32" height="28" rx="3" fill={C.dark} stroke="#111827" strokeWidth="1.4" />
      <text x="60" y="44" fontSize="8" textAnchor="middle" fill="#e5e7eb" fontWeight="700">{kind}</text>
      {/* 触点引线（电气端子向上） */}
      <path d="M52 26V10M68 26V10" stroke={C.copper} strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="52" cy="10" r="3" fill={C.copperL} stroke={C.copper} strokeWidth="1" />
      <circle cx="68" cy="10" r="3" fill={C.copperL} stroke={C.copper} strokeWidth="1" />
    </>
  )
}

export function CompArt({ compId }) {
  if (V2_SET.has(compId) && V2_ART[compId]) {
    return V2_ART[compId]()            // 150×100 坐标系
  }
  const fn = ART[compId]
  return <g transform="translate(15,10)">{fn ? fn() : <circle cx="60" cy="40" r="20" fill="#e2e8f0" stroke={C.edge}/>}</g>
}
