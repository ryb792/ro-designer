// 元件 SVG 图标库：统一 48×48 viewBox，工程示意风格
const S = { fill: 'none', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }

export function CompIcon({ icon, color = '#334155', size = 34 }) {
  const draw = ICONS[icon] || ICONS.union
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <g stroke={color} {...S}>{draw()}</g>
    </svg>
  )
}

const ICONS = {
  valve: () => (
    <>
      <path d="M10 24h10M28 24h10" />
      <path d="M20 14h8l-8 20h8" transform="translate(0,0)" fill="none" />
      <path d="M20 14l-4 20h12l-4-20" fill="rgba(148,163,184,.15)" />
      <path d="M24 14v-6M18 8h12" />
    </>
  ),
  cartridge: () => (
    <>
      <rect x="14" y="8" width="20" height="32" rx="4" fill="rgba(148,163,184,.15)" />
      <path d="M14 16h20M14 32h20" />
      <path d="M10 8h28" strokeWidth={3} />
      <path d="M10 40h28" strokeWidth={3} />
    </>
  ),
  membrane: () => (
    <>
      <rect x="8" y="16" width="32" height="16" rx="8" fill="rgba(148,163,184,.15)" />
      <path d="M8 24h-6M40 20h6M40 28h6" />
      <path d="M24 32v6" />
      <text x="24" y="28" fontSize="8" textAnchor="middle" stroke="none" fill="#475569">RO</text>
    </>
  ),
  pump: () => (
    <>
      <circle cx="24" cy="22" r="11" fill="rgba(148,163,184,.15)" />
      <path d="M24 22l7-6M24 22l7 7M24 22l-8 2" />
      <path d="M24 11v-5M24 33v8M13 22H6" />
      <circle cx="24" cy="22" r="2.5" />
    </>
  ),
  check: () => (
    <>
      <path d="M6 24h36" />
      <path d="M14 18l10 6-10 6z" fill="rgba(148,163,184,.3)" />
      <path d="M32 18v12" />
    </>
  ),
  tee: () => (
    <>
      <path d="M6 18h36M24 18v24" strokeWidth={5} />
    </>
  ),
  elbow: () => (
    <>
      <path d="M8 12v18a6 6 0 006 6h20" strokeWidth={5} fill="none" />
    </>
  ),
  union: () => (
    <>
      <path d="M6 24h36" strokeWidth={5} />
      <rect x="16" y="18" width="16" height="12" rx="2" fill="rgba(148,163,184,.2)" />
    </>
  ),
  reducer: () => (
    <>
      <path d="M6 24h12M30 24h12" strokeWidth={5} />
      <path d="M18 18h12v12H18z" fill="rgba(148,163,184,.2)" />
    </>
  ),
  pipe: () => (
    <>
      <path d="M4 24h40" strokeWidth={4} />
      <path d="M12 20h24M12 28h24" strokeWidth={1.5} />
    </>
  ),
  tank: () => (
    <>
      <path d="M16 10a8 8 0 0116 0v24a8 8 0 01-16 0z" fill="rgba(148,163,184,.15)" />
      <path d="M24 34V14" />
      <path d="M24 40h-0.01M24 2v6" />
      <path d="M12 10h24" />
    </>
  ),
  faucet: () => (
    <>
      <path d="M14 40v-8M8 40h12" />
      <path d="M14 32c0-8 4-10 12-10h14" />
      <path d="M40 22v8" />
      <path d="M14 26h-4v-4h4" />
    </>
  ),
  gauge: () => (
    <>
      <circle cx="24" cy="24" r="14" fill="rgba(148,163,184,.15)" />
      <path d="M24 24l7-8" />
      <path d="M24 38v-2M10 24h2M36 24h2M24 10v2" />
    </>
  ),
  probe: () => (
    <>
      <rect x="16" y="8" width="16" height="20" rx="3" fill="rgba(148,163,184,.15)" />
      <path d="M24 28v14M20 40h8" />
      <path d="M20 14h8M20 19h8" />
    </>
  ),
  switch: () => (
    <>
      <rect x="10" y="14" width="28" height="20" rx="3" fill="rgba(148,163,184,.15)" />
      <path d="M16 24h6l4-6 6 12" />
    </>
  ),
  board: () => (
    <>
      <rect x="8" y="12" width="32" height="24" rx="3" fill="rgba(148,163,184,.15)" />
      <circle cx="17" cy="24" r="5" />
      <path d="M28 18h8M28 24h8M28 30h8" />
    </>
  ),
  power: () => (
    <>
      <rect x="10" y="14" width="28" height="20" rx="4" fill="rgba(148,163,184,.15)" />
      <path d="M24 18v12M20 21l4-3 4 3M18 30h12" />
    </>
  ),
  relay: () => (
    <>
      <rect x="10" y="12" width="28" height="24" rx="3" fill="rgba(148,163,184,.15)" />
      <path d="M16 20h16M16 28h16M24 20v8" />
    </>
  ),
  bracket: () => (
    <>
      <rect x="8" y="10" width="32" height="28" rx="2" fill="rgba(148,163,184,.1)" />
      <circle cx="14" cy="16" r="2" /><circle cx="34" cy="16" r="2" />
      <circle cx="14" cy="32" r="2" /><circle cx="34" cy="32" r="2" />
      <path d="M16 24h16" />
    </>
  ),
}
