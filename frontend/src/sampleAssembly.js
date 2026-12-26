// Cabinet positions are in millimetres. Rotations are XYZ Euler angles in degrees.
const placement = (position, rotation = [0, 0, 0]) => ({ position, rotation })

export const samplePlacements = {
  n1: placement([-324, 292.596, -165]),
  n2: placement([-190, 44, -165]),
  n3: placement([-15, 44, -165]),
  n4: placement([160, 44, -165]),
  n5: placement([282, 312.716, -165]),
  n20: placement([269, 310, -62], [0, 180, 0]),
  n6: placement([32, 291, 18], [0, 180, 0]),
  n7: placement([115, 490, 137]),
  n8: placement([258, 513, 42], [0, 180, 0]),
  n9: placement([170, 513.48, 42], [0, 180, 0]),
  n10: placement([50, 514, 42], [0, 180, 0]),
  n11: placement([-56, 510.62, 42], [0, 180, 0]),
  n12: placement([-224, 0, 118]),
  n13: placement([72, 160, 127]),
  n14: { ...placement([318, 615.987, 165]), mount: 'countertop' },
  n22: placement([225, 472, 216], [0, 180, 0]),
  n15: placement([92, 467, 216], [0, 180, 0]),
  n21: placement([-23, 392, 215], [0, 180, 0]),
  'waste-join': placement([-165, 480.5, 224.5], [-90, 180, 0]),
  drain: placement([-295, 440.35, 216], [0, 90, 0]),
  n17: placement([138, 35, 142]),
  n16: placement([286, 33, 137]),
  n18: placement([-13, 367, -162]),
}
