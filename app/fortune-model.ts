// Model units are the radius of the barrel. +Y is up, +Z faces the viewer.
export type Point = [number, number, number];
type Vertex = { position: Point; normal: Point; uv: [number, number] };

class Surface {
  vertices: number[] = [];

  quad(a: Vertex, b: Vertex, c: Vertex, d: Vertex) {
    for (const corner of [a, b, c, a, c, d]) {
      this.vertices.push(...corner.position, ...corner.normal, ...corner.uv);
    }
  }
}

// Section of the turned wood from the bottom of the foot to the inside floor.
// Closely spaced stations cut the paired grooves and round the lip.
const profile = [
  [0, 0],
  [0.91, 0],
  [0.96, 0.012],
  [0.99, 0.046],
  [1, 0.09],
  [0.99, 0.14],
  [0.957, 0.2],
  [0.953, 0.23],
  [0.95, 0.25],
  [0.923, 0.263],
  [0.953, 0.28],
  [0.965, 0.31],
  [0.994, 0.37],
  [0.996, 0.44],
  [0.984, 0.49],
  [0.948, 0.55],
  [0.937, 0.58],
  [0.93, 0.62],
  [0.93, 0.72],
  [0.94, 0.77],
  [0.97, 0.84],
  [0.971, 0.863],
  [0.956, 0.874],
  [0.979, 0.89],
  [0.993, 0.95],
  [1, 1.1],
  [1, 2.87],
  [0.998, 2.9],
  [0.975, 2.912],
  [0.997, 2.929],
  [0.998, 2.958],
  [0.975, 2.974],
  [0.997, 2.992],
  [0.993, 3.17],
  [0.98, 3.24],
  [0.968, 3.28],
  [0.95, 3.29],
  [0.961, 3.305],
  [0.939, 3.42],
  [0.938, 3.56],
  [0.95, 3.66],
  [0.965, 3.7],
  [0.952, 3.717],
  [0.98, 3.733],
  [1, 3.77],
  [1.01, 3.82],
  [1.01, 3.99],
  [1.005, 4.023],
  [0.99, 4.043],
  [0.96, 4.05],
  [0.903, 4.05],
  [0.882, 4.037],
  [0.873, 4.01],
  [0.873, 0.21],
  [0.85, 0.18],
  [0, 0.18],
];

export function turnedBarrel() {
  const surface = new Surface();
  const segments = 144;
  const rings = profile.map(([radius, height], i) => {
    const before = profile[Math.max(0, i - 1)];
    const after = profile[Math.min(profile.length - 1, i + 1)];
    const slope = Math.atan2(before[0] - after[0], after[1] - before[1]);
    return Array.from({ length: segments + 1 }, (_, step): Vertex => {
      const angle = (step / segments - 0.5) * 2 * Math.PI;
      const x = Math.sin(angle);
      const z = Math.cos(angle);
      return {
        position: [x * radius, height, z * radius],
        normal: [x * Math.cos(slope), Math.sin(slope), z * Math.cos(slope)],
        uv: [angle, height],
      };
    });
  });
  for (let i = 1; i < rings.length; i++) {
    const lower = rings[i - 1];
    const upper = rings[i];
    for (let j = 0; j < segments; j++) {
      surface.quad(lower[j], lower[j + 1], upper[j + 1], upper[j]);
    }
  }
  return surface.vertices;
}

// A broad split bamboo slip with bevels on both faces and two planed shoulders.
// The origin is at its tip so the stamps stay aligned on slips of different lengths.
export function bambooSlip() {
  const surface = new Surface();
  const bevel = 0.008;
  function section(width: number, depth: number, y: number) {
    return [
      [-width + bevel, depth],
      [width - bevel, depth],
      [width, depth - bevel],
      [width, -depth + bevel],
      [width - bevel, -depth],
      [-width + bevel, -depth],
      [-width, -depth + bevel],
      [-width, depth - bevel],
    ].map(([x, z]): Point => [x, y, z]);
  }

  function face(a: Point, b: Point, c: Point, d: Point) {
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const dy = d[1] - a[1];
    const normal: Point = [-dz * dy, dz * (d[0] - a[0]) - dx * (d[2] - a[2]), dx * dy];
    const length = Math.hypot(...normal);
    const vertex = (position: Point): Vertex => ({
      position,
      normal: [normal[0] / length, normal[1] / length, normal[2] / length],
      uv: [position[0], -position[1]],
    });
    surface.quad(vertex(a), vertex(b), vertex(c), vertex(d));
  }
  const rings = [
    section(0.123, 0.037, -5.48),
    section(0.123, 0.037, -0.41),
    section(0.119, 0.037, -0.37),
    section(0.033, 0.032, -0.016),
    section(0.021, 0.024, 0),
  ];
  for (let i = 1; i < rings.length; i++) {
    const lower = rings[i - 1];
    const upper = rings[i];
    for (let j = 0; j < 8; j++) {
      const next = (j + 1) % 8;
      face(lower[j], lower[next], upper[next], upper[j]);
    }
  }
  const tip = rings[rings.length - 1];
  for (let j = 1; j < 7; j++) face(tip[0], tip[j], tip[j + 1], tip[j + 1]);
  return surface.vertices;
}

export function gilding(labels: string[]) {
  // A single atlas for the curved inscription and all 32 individually numbered slips.
  const atlas = document.createElement("canvas");
  atlas.width = 2048;
  atlas.height = 2048;
  const ink = atlas.getContext("2d")!;
  ink.fillStyle = "#000";
  ink.fillRect(0, 0, atlas.width, atlas.height);
  ink.textAlign = "center";
  ink.textBaseline = "middle";
  ink.fillStyle = "#fff";
  ink.strokeStyle = "#fff";
  function brush(text: string, x: number, y: number, size: number) {
    ink.font = size + 'px "KaiTi", "STKaiti", "Kaiti SC", "SimSun", serif';
    ink.lineWidth = size * 0.018;
    ink.fillText(text, x, y);
    ink.strokeText(text, x, y);
  }
  for (const [index, letter] of Array.from("有求必应").entries()) {
    brush(letter, 212 + index * 200, 201, 161);
  }
  brush("签", 512, 635, 692);
  ink.lineWidth = 5;
  ink.beginPath();
  ink.moveTo(174, 1020);
  ink.lineTo(349, 1020);
  ink.moveTo(675, 1020);
  ink.lineTo(850, 1020);
  ink.stroke();
  brush("明月", 512, 1020, 128);
  labels.forEach((label, index) => {
    const x = 32 + index * 64;
    Array.from(label).forEach((letter, row) =>
      brush(letter, x, 1240 + row * 85 + (5 - label.length) * 42, 52),
    );
    ink.fillRect(x - 18, 1156, 36, 3);
    ink.fillRect(x - 18, 1666, 36, 3);
  });
  return atlas;
}
