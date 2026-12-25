import { bambooSlip, gilding, turnedBarrel, type Point } from "./fortune-model";
import { vertexSource, fragmentSource } from "./fortune-shaders";

export const shakeMs = 1480;
export const drawMs = shakeMs + 1830;

function ramp(t: number, from: number, to: number) {
  const u = Math.max(0, Math.min(1, (t - from) / (to - from)));
  return u * u * (3 - 2 * u);
}

function shake(t: number) {
  const envelope = ramp(t, 0, 0.26) * (1 - ramp(t, 1.16, 1.61));
  const angle = t * 14.1 + 1.38 * t * t;
  return {
    sway: envelope * Math.sin(angle),
    pitch: envelope * Math.sin(angle * 0.51 + 0.7),
    lift: envelope * (0.125 + 0.108 * Math.sin(angle * 2 - 0.35)),
    twist: envelope * Math.cos(angle * 0.84),
  };
}

function bundle() {
  // Six staggered ranks. Distribute the numbers independently of the tilt.
  const slips = [];
  for (const [row, count] of [4, 6, 6, 6, 6, 4].entries()) {
    for (let column = 0; column < count; column++) {
      const index: number = slips.length;
      const seed = index * 13.429 + index * index * 0.125;
      const x = (column - (count - 1) / 2) * 0.266 + 0.016 * Math.cos(seed);
      const z = (row - 2.5) * 0.236 + 0.039 * Math.sin(2 * seed);
      slips.push({
        id: 1 + ((index * 13 + 5) % 32),
        x,
        z,
        seed,
        length: 5.58 + 0.143 * Math.sin(seed * 3) + 0.07 * Math.sin(seed * 7),
        yaw: 0.94 * Math.sin(seed * 4 + 0.86),
      });
    }
  }
  return slips;
}

type Slip = ReturnType<typeof bundle>[number];

function slipPose(slip: Slip, time: number, travel: number) {
  const { x, z, seed, length } = slip;
  // The loose ends lag the barrel. Model successive short flights under gravity
  // from the downward strokes, with lower rebounds as the bundle settles.
  const lag = shake(time - 0.065 - 0.024 * Math.sin(seed));
  let bounce = 0;
  for (const tap of [0.24, 0.58, 0.925, 1.25]) {
    const age = time - tap - 0.042 * Math.sin(seed + tap * 26);
    const velocity = (7.25 + 2.14 * Math.sin(seed * 8 + tap * 33)) * (tap > 1.2 ? 0.52 : 1);
    if (age > 0) bounce = Math.max(bounce, velocity * age - 49 * age * age);
  }
  const free = ramp(travel, 0.08, 2.22);
  const roll = (-x * 0.16 + 0.043 * Math.sin(seed * 5) + lag.sway * 0.057) * (1 - free);
  const pitch = (z * 0.142 + 0.023 * Math.cos(seed * 6) - lag.pitch * 0.041) * (1 - free);
  const twist = (slip.yaw + lag.twist * 0.19) * (1 - free);
  // Constrain the centreline at the lip, allowing space for the two corners.
  const rimX = x - 0.34 * roll;
  const rimZ = z + 0.34 * pitch;
  const limit = Math.min(1, 0.749 / Math.hypot(rimX, rimZ));
  const above = length + bounce + travel - 4.05;
  const tip: Point = [
    rimX * limit - roll * above,
    length + bounce + travel,
    rimZ * limit + pitch * above,
  ];
  const angles: Point = [pitch, twist, roll];
  return { tip, angles };
}

function compile(gl: WebGL2RenderingContext, kind: number, source: string) {
  const shader = gl.createShader(kind)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const reason = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(reason || "Unable to compile fortune shader");
  }
  return shader;
}

function programFor(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()!;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ] as const) {
    const shader = compile(gl, kind, source);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const reason = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(reason || "Unable to link fortune shaders");
  }
  gl.useProgram(program);
  return program;
}

export function createScene(canvas: HTMLCanvasElement, labels: string[]) {
  const context = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    powerPreference: "low-power",
  });
  if (!context) return null;
  const gl = context;
  const program = programFor(gl);
  const uniforms = [
    "pose",
    "yaw",
    "tip",
    "angles",
    "camera",
    "piece",
    "lift",
    "atlas",
    "grain",
  ] as const;
  const location = Object.fromEntries(
    uniforms.map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  const vertices: number[] = [];
  function mesh(points: number[]) {
    const offset = vertices.length / 8;
    for (const value of points) vertices.push(value);
    const count = points.length / 8;
    return () => gl.drawArrays(gl.TRIANGLES, offset, count);
  }
  const shadow = mesh(
    [
      [-6, -4],
      [7, -4],
      [7, 5],
      [-6, -4],
      [7, 5],
      [-6, 5],
    ].flatMap(([x, z]) => [x, 0, z, 0, 1, 0, x, z]),
  );
  const barrel = mesh(turnedBarrel());
  const stick = mesh(bambooSlip());
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  for (const [index, offset] of [0, 12, 24].entries()) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, index === 2 ? 2 : 3, gl.FLOAT, false, 32, offset);
  }
  const atlas = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlas);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, gilding(labels));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.uniform1i(location.atlas, 0);

  const grain = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, grain);
  let seed = 9721;
  const noise = Uint8Array.from({ length: 256 * 256 }, () => {
    seed = Math.imul(1664525, seed) + 1013904223;
    return seed >>> 24;
  });
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, noise);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.uniform1i(location.grain, 1);
  gl.enable(gl.DEPTH_TEST);
  const slips = bundle();
  if (labels.length !== slips.length) throw new Error("签号与签束数量不符");

  function render(ms: number, lotId: number) {
    const t = ms / 1000;
    const drawing = ramp(ms, shakeMs - 125, shakeMs + 860);
    const zoom = ramp(ms, shakeMs - 80, shakeMs + 1050);
    const travel = 2.97 * drawing;
    const poses = slips.map((slip) => slipPose(slip, t, slip.id === lotId ? travel : 0));
    const chosen = poses[slips.findIndex((slip) => slip.id === lotId)];
    const { sway, pitch, lift, twist } = shake(t);
    const roll = sway * 0.173;
    const tilt = pitch * 0.072;
    const offset = 0.185 * sway;
    const elevation = lift + Math.hypot(roll, tilt);
    const target = chosen?.tip ?? [0, 0, 0];
    // Follow the vertical extraction independently of lens zoom to keep the tip in shot.
    const focusY = target[1] - 1.34 - target[2] * 0.205;
    gl.uniform4f(
      location.camera,
      zoom * target[0],
      2.84 + lift + travel + (focusY - travel - 2.84) * zoom,
      3.67 - 2.07 * zoom,
      canvas.width / canvas.height,
    );
    gl.uniform4f(location.pose, offset, elevation, roll, tilt);
    gl.uniform1f(location.yaw, 0.046 * (1 - zoom) + twist * 0.17);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(location.piece, -1);
    shadow();
    gl.disable(gl.BLEND);
    gl.uniform1i(location.piece, 0);
    barrel();
    slips.forEach(({ id }, index) => {
      const { tip, angles } = poses[index];
      gl.uniform1i(location.piece, id);
      gl.uniform3fv(location.tip, tip);
      gl.uniform3fv(location.angles, angles);
      gl.uniform1f(location.lift, id === lotId ? travel : 0);
      stick();
    });
    return zoom;
  }
  return {
    render,
    resize() {
      const ratio = Math.min(2.5, Math.max(2, window.devicePixelRatio * 1.5));
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteTexture(grain);
      gl.deleteTexture(atlas);
      gl.useProgram(null);
      gl.deleteProgram(program);
    },
  };
}
