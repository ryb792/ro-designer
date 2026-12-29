import React, { useEffect, useId, useState } from 'react'
import './electricControlRules.css'

const DEFAULT_MODE = 'P-11'
const MIN_SECONDS = 0.01
const MAX_SECONDS = 999 * 60
const MAX_COUNT = 999
const aPulse = ['yyc_a_s', 'A', '吸合时长']
const aDelay = ['yyc_a_s', 'A', '接通延时']
const bPulse = ['yyc_b_s', 'B', '吸合时长']
const bRelease = ['yyc_b_s', 'B', '释放时长']
const cCycles = ['yyc_c_count', 'C', '循环次数']
const aCount = ['yyc_a_count', 'A', '触发次数阈值']

const modeGroups = [
  { title: '点动、触发与释放', modes: {
    'P-11': { label: '点动', detail: '信号有效时吸合，信号撤掉时释放。' },
    'P-12': { label: '自锁', detail: '第一次给信号时吸合，下一次给信号时释放。' },
    'P-13': { label: '触发定时', fields: [aPulse], detail: '给一次信号后吸合 A 秒。计时期间的再次触发不改变剩余时间。' },
    'P-14': { label: '触发定时，可重计时', fields: [aPulse], detail: '给一次信号后吸合 A 秒。计时期间再次触发会从头计时。' },
    'P-15': { label: '触发定时，可累加', fields: [aPulse], detail: '给一次信号后吸合 A 秒。计时期间每次触发再增加 A 秒。' },
    'P-16': { label: '触发定时，可复位', fields: [aPulse], detail: '给一次信号后吸合 A 秒。计时期间再次触发，继电器立即释放。' },
    'P-17': { label: '信号撤掉后延时释放', fields: [['yyc_a_s', 'A', '释放延时']], detail: '有信号立即吸合。信号撤掉达到 A 秒后释放，信号恢复时取消释放计时。' },
    'P-18': { label: '上电吸合一段时间', fields: [aPulse], detail: '模块上电后吸合 A 秒，然后释放，等下次上电再执行。' },
  } },
  { title: '信号延时与脉冲检测', modes: {
    'P-21': { label: '触发后延时保持', fields: [aDelay], detail: '给一次信号，A 秒后吸合并保持到模块断电。' },
    'P-22': { label: '持续信号延时接通', fields: [aDelay], detail: '信号持续达到 A 秒后吸合。信号撤掉时立即释放。' },
    'P-23': { label: '无信号延时接通', fields: [aDelay], detail: '没有信号持续达到 A 秒时吸合。收到信号立即释放。' },
    'P-24': { label: '接通与释放均延时', fields: [['yyc_a_s', 'A', '接通与释放延时']], detail: '有信号持续 A 秒后吸合，信号撤掉持续 A 秒后释放。' },
    'P-25': { label: '持续信号后切换', fields: [['yyc_a_s', 'A', '信号确认时间']], detail: '每次信号持续达到 A 秒后切换一次。两次动作之间先撤掉信号。' },
    'P-26': { label: '信号开始和结束均触发', fields: [aPulse], detail: '给信号和撤掉信号时，各触发一次 A 秒吸合。' },
    'P-27': { label: '脉冲中断检测', fields: [['yyc_a_s', 'A', '脉冲间隔阈值']], detail: '每个脉冲触发时释放。连续 A 秒没有新脉冲后吸合，持续高电平也会开始超时。' },
    'P-28': { label: '上电延时接通', fields: [aDelay], detail: '模块上电 A 秒后吸合，并保持到模块断电。' },
  } },
  { title: '循环与预定时序', modes: {
    'P-31': { label: '上电循环', fields: [aPulse, bRelease], detail: '模块上电后交替吸合 A 秒、释放 B 秒。用动态仿真查看完整循环。' },
    'P-32': { label: '持续信号循环', fields: [aPulse, bRelease], detail: '有信号时交替吸合 A 秒、释放 B 秒。撤掉信号立即结束循环。' },
    'P-33': { label: '信号启停循环', fields: [aPulse, bRelease], detail: '第一次触发开始循环吸合 A 秒、释放 B 秒。再次触发结束循环。' },
    'P-34': { label: '上电延时后吸合定时', fields: [aDelay, bPulse], detail: '上电等待 A 秒，再吸合 B 秒后释放。' },
    'P-35': { label: '信号触发延时与定时', fields: [aDelay, bPulse], detail: '给一次信号，等待 A 秒，再吸合 B 秒后释放。' },
    'P-36': { label: '持续信号延时与定时', fields: [aDelay, bPulse], detail: '有信号持续 A 秒后吸合 B 秒。撤掉信号时停止计时并释放。' },
    'P-37': { label: '触发定时加间隔', fields: [aPulse, ['yyc_b_s', 'B', '禁止再次触发时长']], detail: '触发后吸合 A 秒，再保持释放 B 秒。两段计时结束后接受下一次触发。' },
    'P-38': { label: '触发后吸合两次', fields: [aPulse, bRelease], detail: '触发后吸合 A 秒，释放 B 秒，再吸合 A 秒后结束。' },
  } },
  { title: '撤信号、有限循环与计数', modes: {
    'P-41': { label: '撤信号触发定时', fields: [aPulse], detail: '撤掉信号时吸合 A 秒，然后释放。' },
    'P-42': { label: '撤信号触发延时和定时', fields: [aDelay, bPulse], detail: '撤掉信号即启动计时，等待 A 秒后吸合 B 秒。' },
    'P-43': { label: '持续无信号延时和定时', fields: [aDelay, bPulse], detail: '撤掉信号并持续 A 秒后，吸合 B 秒。在等待 A 秒期间信号恢复时取消本次计时。' },
    'P-44': { label: '上电有限循环', fields: [aPulse, bRelease, cCycles], detail: '上电后交替吸合 A 秒、释放 B 秒，共循环 C 次。' },
    'P-45': { label: '信号触发有限循环', fields: [aPulse, bRelease, cCycles], detail: '触发一次后交替吸合 A 秒、释放 B 秒，共循环 C 次。结束后可再次触发。' },
    'P-46': { label: '超过计数后保持', fields: [aCount], detail: '信号次数超过 A 后吸合，并保持到模块断电。' },
    'P-47': { label: '超过计数后限时吸合', fields: [aCount, bPulse], detail: '信号次数超过 A 后吸合 B 秒，然后释放。' },
    'P-48': { label: '限时计数后吸合', fields: [aCount, bPulse, ['yyc_c_s', 'C', '计数时间窗']], detail: '在 C 秒内的信号次数超过 A 后吸合 B 秒，然后释放。' },
  } },
]
const modes = Object.assign({}, ...modeGroups.map(group => group.modes))

function isSettableSeconds(value) {
  if (!Number.isFinite(value) || value < MIN_SECONDS || value > MAX_SECONDS) return false
  return (value <= 9.99 && value === Number(value.toFixed(2)))
    || (value <= 99.9 && value === Number(value.toFixed(1)))
    || (value <= 999 && Number.isInteger(value))
    || Number.isInteger(value / 60)
}

const isSettableCount = value => Number.isInteger(value) && value >= 1 && value <= MAX_COUNT

function TimerField({ letter, name, count, value, onChange }) {
  const configured = value === undefined ? 1 : value
  const current = Number.isFinite(configured) ? String(configured) : ''
  const label = `${letter} · ${name}（${count ? '次' : '秒'}）`
  const validate = count ? isSettableCount : isSettableSeconds
  const errorId = useId()
  const [draft, setDraft] = useState(current)
  const [invalid, setInvalid] = useState(!validate(configured))
  useEffect(() => {
    setDraft(current)
    setInvalid(!validate(configured))
  }, [current, configured, validate])

  function commit({ currentTarget: input }) {
    const valid = validate(input.valueAsNumber)
    setInvalid(!valid)
    if (valid && input.valueAsNumber !== configured) onChange(input.valueAsNumber)
  }

  return <label>{label}
    <input type="number" min={count ? 1 : MIN_SECONDS} max={count ? MAX_COUNT : MAX_SECONDS}
      step={count ? 1 : MIN_SECONDS} value={draft}
      aria-label={label} aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
      onChange={event => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    {invalid && <span className="electric-rule-warning" id={errorId} role="alert">
      {count ? `请输入 1–${MAX_COUNT} 之间的整数次数。` : '此时间超出面板的设定精度，请按下方时间档修改。'}
    </span>}
  </label>
}

export default function YycTimerSettings({ params, onChange }) {
  const mode = params.yyc_mode === undefined ? DEFAULT_MODE : params.yyc_mode
  const definition = Object.hasOwn(modes, mode) ? modes[mode] : null
  const fields = definition?.fields ?? []
  const hasTime = fields.some(([key]) => key.endsWith('_s'))
  return <section className="electric-rules" aria-label="YYC-2S 定时模式">
    <strong className="electric-rules-title">YYC-2S 定时模式</strong>
    <fieldset className="electric-rule" aria-label="继电器模式设置">
      <label>模式
        <select value={definition ? mode : ''} onChange={event => onChange('yyc_mode', event.target.value)}>
          {!definition && <option value="" disabled>请选择支持的模式</option>}
          {modeGroups.map(group => <optgroup key={group.title} label={group.title}>
            {Object.entries(group.modes).map(([code, { label }]) => <option key={code} value={code}>{code} · {label}</option>)}
          </optgroup>)}
        </select>
      </label>
      {fields.map(([key, letter, name]) => <TimerField key={`${mode}:${key}`} letter={letter} name={name}
        count={key.endsWith('_count')} value={params[key]} onChange={value => onChange(key, value)} />)}
      {definition && <p>{definition.detail}</p>}
      {hasTime && <p>面板时间档为 0.01–9.99 秒（两位小数）、0.1–99.9 秒（一位小数）、1–999 整秒或 1–999 整分钟。</p>}
    </fieldset>
    <p>吸合时 COM 接通 NO，释放时 COM 接通 NC。</p>
  </section>
}
