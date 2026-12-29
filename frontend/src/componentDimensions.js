// Catalogue geometry uses millimetres, with the part's origin at the centre of
// its footprint. Port locations are the exposed mouths of the fittings.
const LEFT = [-1, 0, 0]
const RIGHT = [1, 0, 0]
const UP = [0, 1, 0]
const DOWN = [0, -1, 0]
const FRONT = [0, 0, 1]
const BACK = [0, 0, -1]

export const TUBE_OD_1_4 = 6.35
export const TUBE_OD_3_8 = 9.525

const water = (point, normal, outerDiameter = TUBE_OD_1_4, fitting = 'push-fit', nominal = null) =>
  ({ point, normal, medium: 'water', outerDiameter, fitting, nominal })
const electric = (point, normal) => ({ point, normal, medium: 'electric', fitting: 'terminal' })
const recessedTerminal = (point, normal) => ({ ...electric(point, normal), fitting: 'recessed-terminal' })
const pair = (height = 0.5, depth = 0, od = TUBE_OD_1_4) => ({
  in: water([-0.5, height, depth], LEFT, od),
  out: water([0.5, height, depth], RIGHT, od),
})
const poweredPair = (height = 0.25) => ({
  ...pair(height),
  e_plus: electric([-0.16, 0.81, 0.5], FRONT),
  e_minus: electric([0.16, 0.81, 0.5], FRONT),
})
const filterPorts = pair(0.932)
const switchPorts = {
  ...pair(0.22),
  e1: electric([-0.14, 1, 0], UP),
  e2: electric([0.14, 1, 0], UP),
}
const filter = { size: [121, 298, 121], ports: filterPorts, service: 'sump',
  reference: {
    label: 'Pentair Pentek #10 3G Slim Line w/MB 外形尺寸（模型含通用快接适配）',
    url: 'https://www.pentair.eu/sites/default/files/2022-05/ts_3g_slim_line_housings_en.pdf#page=2',
  },
}

const catalog = {
  inlet: { size: [56, 62, 32], ports: { out: water([0.5, 0.47, 0], RIGHT) } },
  regulator: { size: [57, 61, 39], ports: pair(0.33) },
  pp: filter,
  udf: filter,
  cto: filter,
  uf: filter,
  t33: { size: [252, 54, 54], ports: pair() },
  ro_mem: { size: [329, 66, 66], service: 'membrane', ports: {
    in: water([-0.5, 0.5, 0], LEFT),
    perm: water([0.5, 0.5, 0], RIGHT),
    conc: water([0.5, 0.5, 0.32], RIGHT),
  } },
  pump: { size: [176, 82, 96], ports: {
    in: water([-0.36, 0.63, -0.5], BACK),
    out: water([-0.36, 0.63, 0.5], FRONT),
    e_plus: electric([0.5, 0.42, -0.12], RIGHT),
    e_minus: electric([0.5, 0.42, 0.12], RIGHT),
  } },
  ratio_valve: { size: [61, 27, 26], ports: pair() },
  flush_kit: { size: [62, 49, 34], ports: poweredPair() },
  check_valve: { size: [46, 19, 19], ports: pair() },
  solenoid_inlet: { size: [61, 49, 34], ports: poweredPair() },
  tee: { size: [43, 17, 31], ports: { p1: pair().in, p2: pair().out, p3: water([0, 0.5, 0.5], FRONT) } },
  elbow: { size: [31, 17, 31], ports: {
    in: water([-0.18, 0.5, -0.5], BACK), out: water([0.5, 0.5, 0.18], RIGHT),
  } },
  union: { size: [35, 18, 18], ports: pair() },
  reducer: { size: [34, 22, 22], ports: pair() },
  ball_valve: { size: [54, 36, 27], ports: pair(0.33) },
  pipe: { size: [500, TUBE_OD_1_4, TUBE_OD_1_4], ports: {
    in: water([-0.5, 0.5, 0], LEFT, TUBE_OD_1_4, 'tube'),
    out: water([0.5, 0.5, 0], RIGHT, TUBE_OD_1_4, 'tube'),
  } },
  tank: { size: [228.6, 381, 228.6], ports: { in: water([0, 1, 0], UP) },
    reference: {
      label: 'Amtrol RO-3 140S723 罐体外形尺寸（模型含通用快接适配）',
      url: 'https://www.amtrol.com/wp-content/uploads/2019/07/MC8250-06_19-RO-Brochure.pdf#page=3',
    },
  },
  faucet: { size: [48, 301, 145], ports: { in: water([0, 0, -0.35], DOWN) } },
  gauge: { size: [47, 65, 25], ports: pair(0.14) },
  tds_probe: { size: [45, 45, 22], ports: pair(0.22) },
  high_switch: { size: [50, 41, 30], ports: switchPorts },
  low_switch: { size: [50, 41, 30], ports: switchPorts },
  controller: { size: [119, 29, 67], ports: {
    dc_plus: electric([-0.5, 0.51, 0.08], LEFT),
    dc_minus: electric([-0.5, 0.51, 0.27], LEFT),
    o_pump_p: electric([0.5, 0.51, 0.04], RIGHT),
    o_pump_m: electric([0.5, 0.51, 0.23], RIGHT),
    o_inlet_p: electric([-0.3, 0.51, 0.5], FRONT),
    o_inlet_m: electric([-0.18, 0.51, 0.5], FRONT),
    o_flush_p: electric([0.23, 0.51, 0.5], FRONT),
    o_flush_m: electric([0.35, 0.51, 0.5], FRONT),
  } },
  power: { size: [128, 38, 58], ports: {
    e_plus: electric([0.5, 0.53, -0.12], RIGHT),
    e_minus: electric([0.5, 0.53, 0.12], RIGHT),
  } },
  relay: { size: [39, 29, 28], ports: {
    c_plus: electric([-0.5, 0.48, -0.2], LEFT),
    c_minus: electric([-0.5, 0.48, 0.2], LEFT),
    com: electric([0.5, 0.48, -0.2], RIGHT),
    no: electric([0.5, 0.48, 0.2], RIGHT),
  } },
  programmable_relay: { size: [72, 37, 54], ports: {
    dc_plus: electric([-0.5, 0.47, -0.33], LEFT),
    dc_minus: electric([-0.5, 0.47, -0.11], LEFT),
    i_plus: electric([-0.5, 0.47, 0.11], LEFT),
    i_minus: electric([-0.5, 0.47, 0.33], LEFT),
    com: electric([0.5, 0.47, -0.22], RIGHT),
    no: electric([0.5, 0.47, 0.22], RIGHT),
  } },
  yyc_2s: { size: [70, 28.6, 45], ports: {
    dc_plus: recessedTerminal([-0.5, 0.52, -0.29], LEFT),
    dc_minus: recessedTerminal([-0.5, 0.52, -0.097], LEFT),
    i_plus: recessedTerminal([-0.5, 0.52, 0.097], LEFT),
    i_minus: recessedTerminal([-0.5, 0.52, 0.29], LEFT),
    nc: recessedTerminal([0.5, 0.52, -0.26], RIGHT),
    com: recessedTerminal([0.5, 0.52, 0], RIGHT),
    no: recessedTerminal([0.5, 0.52, 0.26], RIGHT),
  }, reference: { label: '用户提供的 YYC-2S DC 24V 带外壳版商品图' } },
  terminal_block: { size: [38, 21, 40], ports: {
    a1: electric([-0.5, 0.44, -0.3], LEFT),
    a2: electric([-0.5, 0.44, 0], LEFT),
    a3: electric([-0.5, 0.44, 0.3], LEFT),
    b1: electric([0.5, 0.44, -0.3], RIGHT),
    b2: electric([0.5, 0.44, 0], RIGHT),
    b3: electric([0.5, 0.44, 0.3], RIGHT),
  } },
  bracket: { size: [405, 52, 128], ports: {} },
  flush_valve_2way: { size: [55, 44, 33], ports: poweredPair() },
  drain_saddle: { size: [36, 54, 54], ports: { in: water([0, 0.5, 0.5], FRONT) } },
  drain_outlet: { size: [55, 73, 60], ports: { in: water([0, 0.55, 0.5], FRONT) } },
  inline_restrictor: { size: [66, 21, 21], ports: pair() },
  mounting_clip: { size: [79, 75, 26], ports: {} },
  bulkhead_union: { size: [44, 27, 27], ports: pair() },
  reducing_tee: { size: [50, 20, 36], ports: {
    p1: pair(0.5, 0, TUBE_OD_3_8).in,
    p2: pair(0.5, 0, TUBE_OD_3_8).out,
    p3: water([0, 0.5, 0.5], FRONT),
  } },
}

const threaded = (point, normal, nominal) => water(point, normal, null, 'thread', nominal)

function reducerPorts(spec) {
  if (spec === '3分转2分快接') return { in: pair(0.5, 0, TUBE_OD_3_8).in, out: pair().out }
  if (spec === '泵弯头(3分外丝转2分快接)') {
    return { in: threaded([-0.18, 0.5, -0.5], BACK, '3/8″ 外螺纹'), out: water([0.5, 0.5, 0.18], RIGHT) }
  }
  if (spec === '2分丝转2分快接') return { in: threaded([-0.5, 0.5, 0], LEFT, '1/4″ 外螺纹'), out: pair().out }
  return { in: threaded([-0.5, 0.5, 0], LEFT, '1/2″ 外螺纹'), out: pair(0.5, 0, TUBE_OD_3_8).out }
}

function positive(value, fallback, floor = 0.01) {
  if (value === null || value === undefined || value === '') return fallback
  const number = Number(value)
  return Number.isFinite(number) && number >= floor ? number : fallback
}

function getVariant(type, params) {
  if (type === 'pipe') {
    const od = params.size === '3分' ? TUBE_OD_3_8 : TUBE_OD_1_4
    return {
      size: [positive(params.length_m, 0.5) * 1000, od, od],
      ports: {
        in: water([-0.5, 0.5, 0], LEFT, od, 'tube'),
        out: water([0.5, 0.5, 0], RIGHT, od, 'tube'),
      },
    }
  }
  if (type === 'reducer') return { ports: reducerPorts(params.spec) }
  if (type === 'ro_mem' && Number(params.gpd) >= 400) return { size: [359, 97, 97] }
  if (type === 'tank') {
    const gallons = positive(params.volume_g, 3.2)
    if (gallons !== 3.2) {
      const ratio = (gallons / 3.2) ** (1 / 3)
      return { size: catalog.tank.size.map(dimension => Math.round(dimension * ratio)), reference: null }
    }
  }
  return {}
}

function getPort(port, size, overrides = {}) {
  const { point, normal, medium, fitting, nominal } = port
  const isPushFit = fitting === 'push-fit'
  const outerDiameter = port.outerDiameter ? positive(overrides.outerDiameter, port.outerDiameter) : null
  const mouthExtension = isPushFit ? 6 : fitting === 'thread' ? 5 : fitting === 'terminal' ? 3 : 0
  const insertionDepth = isPushFit ? positive(overrides.insertionDepth, outerDiameter > 8 ? 16 : 14, 0) : 0
  // External straight approach is a configurable layout allowance, independent
  // of the portion inserted into the manufacturer's connector.
  const straightLength = isPushFit ? positive(overrides.straightLength, outerDiameter > 8 ? 16 : 12, 0) : 0
  return {
    position: point.map((coordinate, axis) => coordinate * size[axis] + normal[axis] * mouthExtension),
    normal: [...normal], medium, fitting, outerDiameter, insertionDepth, straightLength, nominal,
    mouthExtension,
  }
}

export function getComponentSpec(type, params = {}, dimensionOverrides = {}) {
  const entry = catalog[type]
  if (!Object.hasOwn(catalog, type)) return null
  const variant = { ...entry, ...getVariant(type, params ?? {}) }
  const overrides = dimensionOverrides ?? {}
  const size = ['width', 'height', 'depth'].map((axis, index) => positive(overrides[axis], variant.size[index]))
  const [width, height, depth] = size
  const bounds = { min: [-width / 2, 0, -depth / 2], max: [width / 2, height, depth / 2] }
  const ports = Object.fromEntries(Object.entries(variant.ports).map(([id, port]) =>
    [id, getPort(port, size, overrides.ports?.[id])]))
  const serviceVolumes = []
  if (variant.service === 'sump') {
    serviceVolumes.push({
      label: '滤瓶拆卸空间',
      min: [-width / 2, -35, -depth / 2],
      max: [width / 2, 0, depth / 2],
    })
  }
  if (variant.service === 'membrane') {
    serviceVolumes.push({
      label: 'RO 膜抽取空间',
      min: [-width * 1.45, 0, -depth / 2],
      max: [-width / 2, height, depth / 2],
    })
  }
  return {
    size, ports, bounds, serviceVolumes,
    reference: variant.reference ?? null,
    accuracy: 'draft',
    ...(type === 'faucet' ? { mountingHeight: size[1] * 0.113 } : {}),
  }
}
