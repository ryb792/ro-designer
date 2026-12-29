import React, { useEffect, useId, useState } from 'react'
import './electricControlRules.css'

const PULSE_TIME = '吸合时长'
const ON_DELAY = '接通延时'
const OFF_DELAY = '释放延时'
const DEFAULT_MODE = 'P-11'
const MIN_SECONDS = 0.01
const MAX_SECONDS = 59940
const modes = {
  'P-11': { label: '点动', detail: '信号有效时吸合，信号撤掉时释放。' },
  'P-13': { label: '触发定时', a: PULSE_TIME, detail: '给一次信号后吸合 A 秒。计时期间的再次触发不改变剩余时间。' },
  'P-14': { label: '触发定时，可重计时', a: PULSE_TIME, detail: '给一次信号后吸合 A 秒。计时期间再次触发会从头计时。' },
  'P-17': { label: '信号撤掉后延时释放', a: OFF_DELAY, detail: '有信号立即吸合。信号撤掉后开始计时，达到 A 秒释放。信号恢复时取消释放计时。' },
  'P-18': { label: '上电吸合一段时间', a: PULSE_TIME, detail: '模块上电后吸合 A 秒，然后释放，等下次上电再执行。' },
  'P-22': { label: '持续信号延时接通', a: ON_DELAY, detail: '信号持续达到 A 秒后吸合。信号撤掉时立即释放。' },
  'P-24': { label: '信号接通与释放均延时', a: '接通与释放延时', detail: '有信号持续 A 秒后吸合，信号撤掉持续 A 秒后释放。' },
  'P-28': { label: '上电延时接通', a: ON_DELAY, detail: '模块上电 A 秒后吸合，并保持到模块断电。' },
  'P-31': { label: '上电循环', a: PULSE_TIME, b: '释放时长', detail: '模块上电后交替吸合 A 秒、释放 B 秒。用动态仿真查看完整循环。' },
}

function isSettableSeconds(value) {
  if (!Number.isFinite(value) || value < MIN_SECONDS || value > MAX_SECONDS) return false
  return (value <= 9.99 && value === Number(value.toFixed(2)))
    || (value <= 99.9 && value === Number(value.toFixed(1)))
    || (value <= 999 && Number.isInteger(value))
    || Number.isInteger(value / 60)
}

function TimerField({ letter, name, value, onChange }) {
  const configured = value ?? 1
  const current = String(configured)
  const label = `${letter} · ${name}（秒）`
  const errorId = useId()
  const [draft, setDraft] = useState(current)
  const [invalid, setInvalid] = useState(!isSettableSeconds(configured))
  useEffect(() => {
    setDraft(current)
    setInvalid(!isSettableSeconds(configured))
  }, [current, configured])

  function commit({ currentTarget: input }) {
    const valid = isSettableSeconds(input.valueAsNumber)
    setInvalid(!valid)
    if (valid && input.valueAsNumber !== configured) onChange(input.valueAsNumber)
  }

  return <label>{label}
    <input type="number" min={MIN_SECONDS} max={MAX_SECONDS} step={MIN_SECONDS} value={draft}
      aria-label={label} aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
      onChange={event => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    {invalid && <span className="electric-rule-warning" id={errorId} role="alert">此时间超出面板的设定精度，请按下方时间档修改。</span>}
  </label>
}

export default function YycTimerSettings({ params, onChange }) {
  const mode = params.yyc_mode ?? DEFAULT_MODE
  const definition = Object.hasOwn(modes, mode) ? modes[mode] : null
  return <section className="electric-rules" aria-label="YYC-2S 定时模式">
    <strong className="electric-rules-title">YYC-2S 定时模式</strong>
    <fieldset className="electric-rule" aria-label="继电器模式设置">
      <label>模式
        <select value={definition ? mode : ''} onChange={event => onChange('yyc_mode', event.target.value)}>
          {!definition && <option value="" disabled>请选择支持的模式</option>}
          {Object.entries(modes).map(([code, { label }]) => <option key={code} value={code}>{code} · {label}</option>)}
        </select>
      </label>
      {definition?.a && <TimerField key="a" letter="A" name={definition.a} value={params.yyc_a_s}
        onChange={value => onChange('yyc_a_s', value)} />}
      {definition?.b && <TimerField key="b" letter="B" name={definition.b} value={params.yyc_b_s}
        onChange={value => onChange('yyc_b_s', value)} />}
      {definition && <p>{definition.detail}</p>}
      {definition?.a && <p>面板时间档为 0.01–9.99 秒（两位小数）、0.1–99.9 秒（一位小数）、1–999 整秒或 1–999 整分钟。</p>}
    </fieldset>
    <p>吸合时 COM 接通 NO，释放时 COM 接通 NC。模式依据所提供的商品图。</p>
  </section>
}
