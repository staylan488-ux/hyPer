/*
 * The molten glass behind hyPer's four tabs, behind the landing page too.
 *
 * It is the app's own field, not a likeness of it: the same stable-fluids
 * simulation and the same shading as the browser prototypes the iPhone app's
 * Metal code was ported from (native/modules/hyper-glass-field/reference:
 * fluid-core.js for the simulation, glass6.html for the look, glass7.html for
 * the keep-alive), run the way the app runs it (ios/GlassWorld.swift):
 *
 * - one step a frame, at the display's own rate, with that frame's length;
 * - quiet: something to notice, drawn at a fraction of the prototypes' strength;
 * - it stirs under a pointer or a finger and with the page's scrolling, and a
 *   warm wave rises through it from a workout press;
 * - 15 s after the last sign of anyone using the page it fades away, still
 *   moving, and only then stops drawing, on the bare page. It is never left
 *   frozen on screen. Any use fades it back in;
 * - Reduce Motion holds it still, Increase Contrast draws it fainter.
 *
 * Where the browser cannot draw it (no WebGL 2, no float targets, a lost
 * context, frames that will not keep up) there is the bare page, which is
 * also what the app shows at rest.
 */

// The reference's tuning, kept literally (ios/GlassFluid.swift, GlassTuning).
const T = {
  curl: 4,
  velocityDissipation: 0.6,
  dyeDissipation: 0.03,
  pressureKeep: 0.8,
  pressureIterations: 20,

  warmSteps: 480,
  warmSeed: 31,
  warmDyeDark: 0.035,
  warmDyeLight: 0.045,
  warmForce: 260,
  warmRadius: 0.0045,

  eddyForce: 9,
  eddyRadius: 0.02,

  fingerRadius: 0.0022,

  ember: [1.0, 0.3, 0.16],
  waveDye: 0.16,
  waveForce: 1250,
  waveRadius: 0.0045,
  waveSide: [0.12, 0.02],
  waveSideForce: [380, 420],
  waveSideRadius: 0.004,
  waveSteps: 8,

  keepSeed: 77,
  keepTargetDark: 0.4,
  keepTargetLight: 0.3,
  keepCooldown: 8,
  meterEvery: 10,
  meterColumns: 135,

  stirForce: 500,
  stirMax: 30,
  stirRadius: 0.02,

  restAfter: 15,
  fadeOut: 2.5,
  fadeIn: 0.8,
  waveGain: 0.9,
};

// The screen those numbers were judged on: forces there are in velocity cells
// a second on a 128-cell-wide grid, and sizes are shares of its height. Here
// the grid follows the window instead: a phone gets the app's field as it is,
// and a wider window gets the same field drawn larger (never a finer, busier
// one), so the glass keeps its character at any size.
const APP = { width: 402, height: 874, cell: 402 / 128, dye: 402 / 512 };

// How the glass looks here: the app's own "faint" look (ios/GlassWorld.swift,
// GlassLook.named["faint"]), so the field behind the page has the same quiet
// presence and pace as behind the app's four tabs.
const LOOK = {
  gain: 0.48,
  gainLight: 0.32,
  amount: 0.42,
  drift: 0.3,
  touch: 0.2,
  calm: 2.4,
};

const VERTEX = `#version 300 es
in vec2 aPos;
uniform vec2 texel;
out vec2 vUv, vL, vR, vT, vB;
void main() {
  vUv = aPos * .5 + .5;
  vL = vUv - vec2(texel.x, 0.);
  vR = vUv + vec2(texel.x, 0.);
  vT = vUv + vec2(0., texel.y);
  vB = vUv - vec2(0., texel.y);
  gl_Position = vec4(aPos, 0., 1.);
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv, vL, vR, vT, vB;
out vec4 o;
`;

const FRAGMENT = {
  // The reference's splat. With `need` above zero it is the keep-alive's: it only lands while
  // the meter (how much glass is showing, averaged down to one texel) reads under that level.
  splat: `${HEAD}
uniform sampler2D uTarget, uMeter;
uniform float aspect, radius, need;
uniform vec3 color;
uniform vec2 point;
void main() {
  vec2 p = vUv - point;
  p.x *= aspect;
  vec3 s = exp(-dot(p, p) / radius) * color;
  if (need > 0.) s *= 1. - step(need, textureLod(uMeter, vec2(.5), 16.).r * 255.);
  o = vec4(texture(uTarget, vUv).xyz + s, 1.);
}`,
  advect: `${HEAD}
uniform sampler2D uVelocity, uSource;
uniform vec2 simTexel;
uniform float dt, dissipation;
void main() {
  vec2 coord = vUv - dt * texture(uVelocity, vUv).xy * simTexel;
  o = texture(uSource, coord) / (1. + dissipation * dt);
}`,
  divergence: `${HEAD}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).x, R = texture(uVelocity, vR).x, T = texture(uVelocity, vT).y, B = texture(uVelocity, vB).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vL.x < 0.) L = -C.x;
  if (vR.x > 1.) R = -C.x;
  if (vT.y > 1.) T = -C.y;
  if (vB.y < 0.) B = -C.y;
  o = vec4(.5 * (R - L + T - B), 0., 0., 1.);
}`,
  curl: `${HEAD}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).y, R = texture(uVelocity, vR).y, T = texture(uVelocity, vT).x, B = texture(uVelocity, vB).x;
  o = vec4(.5 * (R - L - T + B), 0., 0., 1.);
}`,
  vorticity: `${HEAD}
uniform sampler2D uVelocity, uCurl;
uniform float curl, dt;
void main() {
  float L = texture(uCurl, vL).x, R = texture(uCurl, vR).x, T = texture(uCurl, vT).x, B = texture(uCurl, vB).x, C = texture(uCurl, vUv).x;
  vec2 f = .5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f /= length(f) + .0001;
  f *= curl * C;
  f.y *= -1.;
  vec2 v = texture(uVelocity, vUv).xy + f * dt;
  o = vec4(clamp(v, -1000., 1000.), 0., 1.);
}`,
  pressure: `${HEAD}
uniform sampler2D uPressure, uDivergence;
void main() {
  float L = texture(uPressure, vL).x, R = texture(uPressure, vR).x, T = texture(uPressure, vT).x, B = texture(uPressure, vB).x;
  o = vec4((L + R + B + T - texture(uDivergence, vUv).x) * .25, 0., 0., 1.);
}`,
  gradient: `${HEAD}
uniform sampler2D uPressure, uVelocity;
void main() {
  float L = texture(uPressure, vL).x, R = texture(uPressure, vR).x, T = texture(uPressure, vT).x, B = texture(uPressure, vB).x;
  vec2 v = texture(uVelocity, vUv).xy - vec2(R - L, T - B);
  o = vec4(v, 0., 1.);
}`,
  clear: `${HEAD}
uniform sampler2D uTexture;
uniform float value;
void main() {
  o = value * texture(uTexture, vUv);
}`,
  // glass6.html's SHADE: the dye as a body of glass, lit on its edges. Dark:
  // light on the edges over true black. Light: the same lines in soft grey on
  // chalk. Both are worked out here so one can turn into the other.
  shade: `${HEAD}
uniform sampler2D uDye;
uniform vec2 uEps;
uniform float uLight;
uniform vec2 uGain;
uniform float uWave;
uniform float uQuiet;
uniform float uMeasure;
vec3 toSrgb(vec3 c) {
  c = max(c, 0.);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
}
float L1(vec2 uv) { return length(texture(uDye, uv).rgb); }
float h21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
void main() {
  vec3 d = texture(uDye, vUv).rgb;
  float c = length(d);
  float dx = L1(vUv + vec2(uEps.x, 0.)) - L1(vUv - vec2(uEps.x, 0.));
  float dy = L1(vUv + vec2(0., uEps.y)) - L1(vUv - vec2(0., uEps.y));
  vec3 n = normalize(vec3(-dx * 3., -dy * 3., .35));
  vec3 Lt = normalize(vec3(-.45, .65, .6));
  float body = smoothstep(.02, .14, c);
  float warm = clamp((d.r - d.b) / max(c, 1e-4) * 1.4, 0., 1.);
  vec3 ember = vec3(1., .45, .22);
  float spec = pow(clamp(dot(reflect(-Lt, n), vec3(0., 0., 1.)), 0., 1.), 24.);
  float edge = smoothstep(.01, .16, length(vec2(dx, dy)) * 3.);
  float fres = pow(1. - n.z, 1.6) * edge;

  // How strongly it is drawn: the app's "faint" gain, with the warm wave kept
  // nearer full so the one loud moment stays a moment; with Increase Contrast it
  // is drawn faintly, so text over an edge keeps its contrast.
  float gd = mix(uGain.x, max(uGain.x, uWave), warm);
  gd = mix(gd, min(gd, .3), uQuiet);
  float gl = mix(uGain.y, max(uGain.y, uWave), warm);
  gl = mix(gl, min(gl, .4), uQuiet);

  vec3 hi = mix(vec3(.88, .93, 1.), ember, warm);
  vec3 dark = clamp(toSrgb(body * (hi * spec * 1.35 + hi * fres * 1.1)), 0., 1.) * gd;

  vec3 ground = vec3(.949, .945, .929);
  float lines = clamp((spec * 2.1 + fres * 1.7) * body, 0., 1.);
  vec3 ink = mix(vec3(.42, .43, .46), vec3(.80, .36, .20), warm);
  vec3 light = mix(ground, mix(ground, ink, lines * .85), gl);

  vec3 col = mix(dark, light, uLight);
  if (uMeasure > .5) {
    // The meter: this pixel's largest 8-bit difference from the page colour, as the
    // keep-alive was tuned to read it (reference/glass7.html).
    vec3 q = floor(clamp(col, 0., 1.) * 255. + .5);
    vec3 page = mix(vec3(0.), vec3(242., 241., 237.), uLight);
    vec3 off = abs(q - page);
    o = vec4(vec3(max(off.r, max(off.g, off.b)) / 255.), 1.);
    return;
  }
  // A grain too fine to see, only where there is glass, so its soft edges
  // never band; the bare page stays exactly the page's colour.
  float there = mix(smoothstep(.004, .03, dot(dark, vec3(.2126, .7152, .0722))), lines * gl, uLight);
  col += (h21(gl_FragCoord.xy) - .5) / 255. * 1.5 * there;
  o = vec4(col, 1.);
}`,
};

/** The reference's seeded random (mulberry32), bit for bit. */
function mulberry32(seed) {
  let a = seed;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

class Glass {
  constructor(canvas, gl, options) {
    this.canvas = canvas;
    this.gl = gl;
    this.light = Boolean(options.light);
    this.quiet = Boolean(options.quiet);
    this.still = Boolean(options.still);
    this.hold = Boolean(options.hold);
    this.onOff = options.onOff || (() => {});

    this.raf = 0;
    this.last = 0;
    this.lost = false;
    this.off = false;
    this.tier = 0;
    this.tick = this.tick.bind(this);

    this.lightMix = this.light ? 1 : 0;
    this.quietMix = this.quiet ? 1 : 0;
    this.presence = 0;
    this.resting = false;
    this.lastUse = performance.now();
    this.needsDraw = true;

    this.queue = [];
    this.waves = [];
    this.finger = null;
    this.scrollAt = null;

    this.setUp();
    this.listen();
  }

  // ── GL ────────────────────────────────────────────────────────────────

  setUp() {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);

    this.formats = this.pickFormats();
    if (!this.formats) throw new Error('no float render target');

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.programs = {};
    for (const [name, source] of Object.entries(FRAGMENT)) this.programs[name] = this.program(source);

    this.build();
  }

  /** The half-float formats this browser can draw into: one, two and four channels, or wider ones standing in. */
  pickFormats() {
    const gl = this.gl;
    const rgba = { internal: gl.RGBA16F, format: gl.RGBA };
    const rg = { internal: gl.RG16F, format: gl.RG };
    const r = { internal: gl.R16F, format: gl.RED };
    const draws = (f) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, f.internal, 4, 4, 0, f.format, gl.HALF_FLOAT, null);
      const frame = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(frame);
      gl.deleteTexture(texture);
      return ok;
    };
    if (!draws(rgba)) return null;
    const two = draws(rg) ? rg : rgba;
    return { four: rgba, two, one: draws(r) ? r : two };
  }

  program(fragment) {
    const gl = this.gl;
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'program');
    const u = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  target(w, h, f, filter = this.gl.LINEAR) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (f) gl.texImage2D(gl.TEXTURE_2D, 0, f.internal, w, h, 0, f.format, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { texture, frame, w, h };
  }

  pair(w, h, f) {
    let read = this.target(w, h, f);
    let write = this.target(w, h, f);
    return {
      get read() {
        return read;
      },
      get write() {
        return write;
      },
      swap() {
        const t = read;
        read = write;
        write = t;
      },
      all: () => [read, write],
    };
  }

  attach(target, unit) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    return unit;
  }

  use(name) {
    const program = this.programs[name];
    this.gl.useProgram(program.p);
    return program;
  }

  /** Draws the current program into a target (or the canvas), as the reference's `run`. */
  run(program, target, texel) {
    const gl = this.gl;
    if (program.u.texel) gl.uniform2f(program.u.texel, texel[0], texel[1]);
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
      gl.viewport(0, 0, target.w, target.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // ── The field ─────────────────────────────────────────────────────────

  /** The window's size in CSS px, and the canvas's own pixels for it. */
  measure() {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    const scale = Math.min(window.devicePixelRatio || 1, 2) * [1, 0.66, 0.5][Math.min(this.tier, 2)];
    let bw = Math.round(w * scale);
    let bh = Math.round(h * scale);
    const most = 3.6e6;
    if (bw * bh > most) {
      const s = Math.sqrt(most / (bw * bh));
      bw = Math.round(bw * s);
      bh = Math.round(bh * s);
    }
    return { w, h, bw: Math.max(1, bw), bh: Math.max(1, bh) };
  }

  /** Builds the grids for the window as it is, and starts the warm-up. */
  build() {
    const gl = this.gl;
    this.dispose();
    const size = this.measure();
    this.size = size;
    this.canvas.width = size.bw;
    this.canvas.height = size.bh;

    const aspect = size.w / size.h;
    this.aspect = aspect;
    // How much larger than on the phone the glass is drawn: 1 on a phone, up to 2 on a desk.
    const zoom = clamp(Math.sqrt(size.w / APP.width), 1, 2);
    this.zoom = zoom;
    this.simW = clamp(Math.round(size.w / (APP.cell * zoom)), 96, 384);
    this.simH = Math.max(2, Math.round(this.simW / aspect));
    this.dyeW = clamp(Math.round(size.w / (APP.dye * zoom)), 384, 1536);
    this.dyeH = Math.max(2, Math.round(this.dyeW / aspect));
    // The reference's forces (in its own cells a second) and sizes (shares of its height), on this grid.
    this.force = (APP.cell * zoom) / (size.w / this.simW);
    this.reach = clamp(((APP.height * zoom) / size.h) ** 2, 0.25, 6);
    // More room holds more glass: the app's three eddies and thirty splats are a phone's worth.
    this.room = clamp((size.w * size.h) / (APP.width * APP.height * zoom * zoom), 0.7, 4);

    const f = this.formats;
    this.velocity = this.pair(this.simW, this.simH, f.two);
    this.dye = this.pair(this.dyeW, this.dyeH, f.four);
    this.pressure = this.pair(this.simW, this.simH, f.one);
    this.divergence = this.target(this.simW, this.simH, f.one);
    this.curl = this.target(this.simW, this.simH, f.one);

    // The meter: how much glass is showing, measured a few times a second into a small
    // picture whose smallest mip is its mean. The keep-alive's splat reads that one texel on
    // the GPU, so nothing is ever read back and no frame waits on it.
    const mw = T.meterColumns;
    const mh = clamp(Math.round(mw / aspect), 8, 400);
    this.meter = this.target(mw, mh, f.one);
    gl.bindTexture(gl.TEXTURE_2D, this.meter.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
    this.meterTimer = 0;

    this.builtLight = this.light;
    this.simTime = 0;
    this.keepRandom = mulberry32(T.keepSeed);
    // The first top-up waits for the first reading.
    this.keepCool = 0.4;
    this.queue.length = 0;
    this.waves.length = 0;
    this.finger = null;
    this.presence = 0;
    this.resting = false;
    this.lastUse = performance.now();
    this.slow = { frames: 0, late: 0 };

    this.warm = { step: 0, random: mulberry32(T.warmSeed) };
    this.canvas.classList.remove('is-live');
    this.request();
  }

  dispose() {
    const gl = this.gl;
    const drop = (t) => {
      if (!t) return;
      gl.deleteFramebuffer(t.frame);
      gl.deleteTexture(t.texture);
    };
    for (const pair of [this.velocity, this.dye, this.pressure]) if (pair) pair.all().forEach(drop);
    drop(this.divergence);
    drop(this.curl);
    drop(this.meter);
    this.velocity = this.dye = this.pressure = this.divergence = this.curl = this.meter = null;
  }

  /**
   * The reference's `splat(x, y, dx, dy, color, radius)`: a velocity splat, plus a dye splat
   * when coloured. `need` (the keep-alive's level) lets it land only while the meter reads under it.
   */
  splat(x, y, dx, dy, color, radius, need = 0) {
    const gl = this.gl;
    let p = this.use('splat');
    gl.uniform1i(p.u.uTarget, this.attach(this.velocity.read, 0));
    gl.uniform1i(p.u.uMeter, this.attach(this.meter, 2));
    gl.uniform1f(p.u.need, need);
    gl.uniform1f(p.u.aspect, this.aspect);
    gl.uniform2f(p.u.point, x, y);
    gl.uniform3f(p.u.color, dx, dy, 0);
    gl.uniform1f(p.u.radius, radius);
    this.run(p, this.velocity.write, [1 / this.simW, 1 / this.simH]);
    this.velocity.swap();
    if (color) {
      gl.uniform1i(p.u.uTarget, this.attach(this.dye.read, 0));
      gl.uniform3f(p.u.color, color[0], color[1], color[2]);
      this.run(p, this.dye.write, [1 / this.dyeW, 1 / this.dyeH]);
      this.dye.swap();
    }
  }

  /** One simulation step, in the reference's order. */
  step(dt, velocityDissipation, pressureKeep) {
    const gl = this.gl;
    const st = [1 / this.simW, 1 / this.simH];
    let p = this.use('curl');
    gl.uniform1i(p.u.uVelocity, this.attach(this.velocity.read, 0));
    this.run(p, this.curl, st);

    p = this.use('vorticity');
    gl.uniform1i(p.u.uVelocity, this.attach(this.velocity.read, 0));
    gl.uniform1i(p.u.uCurl, this.attach(this.curl, 1));
    gl.uniform1f(p.u.curl, T.curl);
    gl.uniform1f(p.u.dt, dt);
    this.run(p, this.velocity.write, st);
    this.velocity.swap();

    p = this.use('divergence');
    gl.uniform1i(p.u.uVelocity, this.attach(this.velocity.read, 0));
    this.run(p, this.divergence, st);

    p = this.use('clear');
    gl.uniform1i(p.u.uTexture, this.attach(this.pressure.read, 0));
    gl.uniform1f(p.u.value, pressureKeep);
    this.run(p, this.pressure.write, st);
    this.pressure.swap();

    p = this.use('pressure');
    gl.uniform1i(p.u.uDivergence, this.attach(this.divergence, 0));
    const rounds = this.tier > 1 ? 12 : T.pressureIterations;
    for (let i = 0; i < rounds; i++) {
      gl.uniform1i(p.u.uPressure, this.attach(this.pressure.read, 1));
      this.run(p, this.pressure.write, st);
      this.pressure.swap();
    }

    p = this.use('gradient');
    gl.uniform1i(p.u.uPressure, this.attach(this.pressure.read, 0));
    gl.uniform1i(p.u.uVelocity, this.attach(this.velocity.read, 1));
    this.run(p, this.velocity.write, st);
    this.velocity.swap();

    p = this.use('advect');
    gl.uniform1i(p.u.uVelocity, this.attach(this.velocity.read, 0));
    gl.uniform1i(p.u.uSource, this.attach(this.velocity.read, 0));
    gl.uniform2f(p.u.simTexel, st[0], st[1]);
    gl.uniform1f(p.u.dt, dt);
    gl.uniform1f(p.u.dissipation, velocityDissipation);
    this.run(p, this.velocity.write, st);
    this.velocity.swap();

    p = this.use('advect');
    gl.uniform1i(p.u.uVelocity, this.attach(this.velocity.read, 0));
    gl.uniform1i(p.u.uSource, this.attach(this.dye.read, 1));
    gl.uniform2f(p.u.simTexel, st[0], st[1]);
    gl.uniform1f(p.u.dt, dt);
    gl.uniform1f(p.u.dissipation, T.dyeDissipation);
    this.run(p, this.dye.write, [1 / this.dyeW, 1 / this.dyeH]);
    this.dye.swap();
  }

  /** Multiplies the dye: the two appearances hold different amounts of it, and the dye is linear. */
  scaleDye(value) {
    const gl = this.gl;
    const p = this.use('clear');
    gl.uniform1i(p.u.uTexture, this.attach(this.dye.read, 0));
    gl.uniform1f(p.u.value, value);
    this.run(p, this.dye.write, [1 / this.dyeW, 1 / this.dyeH]);
    this.dye.swap();
  }

  /** One of the warm-up's seeded splats of glass; with `need`, a top-up that lands only when wanted. */
  seed(random, force, need = 0) {
    const amount = this.light ? T.warmDyeLight : T.warmDyeDark;
    const x = 0.1 + 0.8 * random();
    const y = 0.08 + 0.84 * random();
    const a = random() * Math.PI * 2;
    const m = 1.2 * amount;
    this.splat(x, y, Math.cos(a) * force * this.force, Math.sin(a) * force * this.force, [m, m, m], T.warmRadius * this.reach, need);
  }

  /**
   * The reference's warm-up, so the material starts settled and spread out:
   * 480 steps, seeded splats on the first 90 (every third). It runs out of
   * sight, a few milliseconds a frame, so nothing else on the page waits for it.
   */
  warmUp(budget) {
    const started = performance.now();
    const warm = this.warm;
    // Match GlassFluid.encodeWarmUp: amount under 1 leaves out the later warm-up splats,
    // scaled by room so a wider screen holds the same quiet density as the phone.
    const total = Math.max(1, Math.round(30 * LOOK.amount * this.room));
    while (warm.step < T.warmSteps) {
      const i = warm.step;
      if (i < 90 && i % 3 === 0) {
        const slot = i / 3;
        const count = total <= 30
          ? (slot < total ? 1 : 0)
          : Math.floor(((slot + 1) * total) / 30) - Math.floor((slot * total) / 30);
        for (let n = 0; n < count; n++) this.seed(warm.random, T.warmForce);
      }
      this.step(1 / 60, T.velocityDissipation, T.pressureKeep);
      warm.step += 1;
      if ((i & 3) === 3 && performance.now() - started > budget) return;
    }
    this.warm = null;
    this.gl.flush();
  }

  /** The three broad wandering eddies (more where there is more room), every step. */
  eddies(k) {
    const ts = this.simTime;
    const count = Math.round(3 * Math.sqrt(this.room));
    const f = T.eddyForce * k * LOOK.drift * this.force;
    for (let e = 0; e < count; e++) {
      const x = 0.5 + 0.38 * Math.sin(ts * (0.07 + e * 0.03) + e * 2.1);
      const y = 0.5 + 0.4 * Math.sin(ts * (0.05 + e * 0.02) + e * 1.3);
      const a = ts * (0.15 + e * 0.05) + e;
      this.splat(x, y, Math.cos(a) * f, Math.sin(a) * f, null, T.eddyRadius * this.reach);
    }
  }

  /** One frame of the warm wave from (x, y): up from the press, and out to either side. */
  waveStep(x, y, s) {
    const k = T.waveDye * s;
    const f = this.force * s;
    const ox = (T.waveSide[0] * APP.width * this.zoom) / this.size.w;
    const oy = (T.waveSide[1] * APP.height * this.zoom) / this.size.h;
    this.splat(x, y, 0, T.waveForce * f, [T.ember[0] * k, T.ember[1] * k, T.ember[2] * k], T.waveRadius * this.reach);
    this.splat(x - ox, y + oy, -T.waveSideForce[0] * f, T.waveSideForce[1] * f, null, T.waveSideRadius * this.reach);
    this.splat(x + ox, y + oy, T.waveSideForce[0] * f, T.waveSideForce[1] * f, null, T.waveSideRadius * this.reach);
  }

  shadeInto(target, gain, light, quiet, wave, measure = 0) {
    const gl = this.gl;
    const p = this.use('shade');
    gl.uniform1f(p.u.uMeasure, measure);
    gl.uniform1i(p.u.uDye, this.attach(this.dye.read, 0));
    // The slope is read across the same span of glass as the app reads it.
    gl.uniform2f(p.u.uEps, (2 * APP.dye * this.zoom) / this.size.w, (2 * APP.dye * this.zoom) / this.size.h);
    gl.uniform1f(p.u.uLight, light);
    gl.uniform2f(p.u.uGain, gain[0], gain[1]);
    gl.uniform1f(p.u.uWave, wave);
    gl.uniform1f(p.u.uQuiet, quiet);
    this.run(p, target, [1 / this.dyeW, 1 / this.dyeH]);
  }

  draw() {
    const shown = this.presence * this.presence * (3 - 2 * this.presence);
    this.shadeInto(null, [LOOK.gain * shown, LOOK.gainLight * shown], this.lightMix, this.quietMix, T.waveGain * shown);
  }

  /** Measures how much glass is showing: the picture at the reference's strength, small, then averaged. */
  measureGlass() {
    const gl = this.gl;
    this.shadeInto(this.meter, [1, 1], this.light ? 1 : 0, 0, 1, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.meter.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  // ── Frames ────────────────────────────────────────────────────────────

  request() {
    if (!this.raf && !this.lost && !this.off && !document.hidden) this.raf = requestAnimationFrame(this.tick);
  }

  tick(now) {
    this.raf = 0;
    if (this.lost || this.off) return;
    const raw = this.last ? (now - this.last) / 1000 : 1 / 60;
    this.last = now;
    const dt = clamp(raw, 1 / 240, 1 / 30);

    if (this.warm) {
      this.warmUp(5);
      if (!this.warm) {
        this.lastUse = now;
        this.canvas.classList.add('is-live');
      }
      this.request();
      return;
    }

    // The appearance turns over a little at a time.
    const lightWanted = this.light ? 1 : 0;
    if (this.lightMix !== lightWanted) {
      const move = raw / 0.42;
      this.lightMix = lightWanted > this.lightMix ? Math.min(1, this.lightMix + move) : Math.max(0, this.lightMix - move);
    }
    const quietWanted = this.quiet ? 1 : 0;
    if (this.quietMix !== quietWanted) this.quietMix = quietWanted;
    const turning = this.lightMix !== lightWanted;

    const moving = !this.still;
    let stepping = moving;
    if (moving) {
      // Rest: once nobody has used the page for a while the glass fades away, still moving at
      // its own pace, and the frames stop only when none of it is left. Any use fades it back.
      const wanted = !this.hold && (now - this.lastUse) / 1000 > T.restAfter ? 0 : 1;
      if (wanted < this.presence) this.presence = Math.max(0, this.presence - dt / T.fadeOut);
      else if (wanted > this.presence) this.presence = Math.min(1, this.presence + dt / T.fadeIn);
      this.resting = wanted === 0 && this.presence === 0;
      stepping = !this.resting;
    } else {
      // Still glass never rests: it shows whole.
      this.presence = 1;
      this.resting = false;
    }

    if (this.builtLight !== this.light) {
      // The two appearances hold different amounts of dye; the dye is linear, so scaling it
      // gives the other one's field at once.
      const held = (light) => (light ? T.warmDyeLight : T.warmDyeDark);
      this.scaleDye(clamp(held(this.light) / held(this.builtLight), 0.4, 2.5));
      this.builtLight = this.light;
      this.meterTimer = 0;
    }

    if (stepping) {
      const k = dt * 60; // this step, measured in the reference's 60 Hz frames
      // The keep-alive: the dye thins out, and the display only draws where enough is left.
      // Whenever the meter reads under the look's level, one more splat of glass goes in.
      this.keepCool -= dt;
      if (this.keepCool <= 0) {
        this.keepCool = T.keepCooldown / 60;
        const level = (this.light ? T.keepTargetLight : T.keepTargetDark) * LOOK.amount;
        this.seed(this.keepRandom, T.warmForce * (0.5 + 0.5 * LOOK.drift), level);
      }
      this.eddies(k);
      for (const s of this.queue) this.splat(s.x, s.y, s.dx, s.dy, null, s.radius);
      this.queue.length = 0;
      if (this.waves.length) {
        for (const w of this.waves) {
          this.waveStep(w.x, w.y, Math.min(dt, w.left) * 60);
          w.left -= dt;
        }
        this.waves = this.waves.filter((w) => w.left > 0);
      }
      this.step(dt, T.velocityDissipation * LOOK.calm, Math.pow(T.pressureKeep, k));
      this.simTime += dt;
      this.meterTimer -= dt;
      if (this.meterTimer <= 0) {
        this.meterTimer = T.meterEvery / 60;
        this.measureGlass();
      }
    } else {
      this.queue.length = 0;
      this.waves.length = 0;
    }
    this.draw();
    this.needsDraw = false;

    if (stepping && this.presence === 1) this.keepsUp(raw);
    if (stepping || turning) this.request();
    else this.last = 0;
  }

  /**
   * Frames that will not keep up are worse than no glass: first it is drawn with fewer pixels,
   * then solved more roughly, then it steps back for the bare page. A steady 30 a second (a
   * phone saving power) is not that; only frames that keep arriving late are.
   */
  keepsUp(raw) {
    if (this.hold) return;
    const slow = this.slow;
    slow.frames += 1;
    if (raw > 0.05) slow.late += 1;
    if (slow.frames < 90) return;
    const late = slow.late / slow.frames;
    this.slow = { frames: 0, late: 0 };
    if (late < 0.3) return;
    this.tier += 1;
    if (this.tier > 2) {
      this.turnOff();
      return;
    }
    const size = this.measure();
    this.size = { ...this.size, bw: size.bw, bh: size.bh };
    this.canvas.width = size.bw;
    this.canvas.height = size.bh;
  }

  turnOff() {
    this.off = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas.classList.remove('is-live');
    this.onOff();
  }

  // ── What the page sends it ────────────────────────────────────────────

  /** Someone is using the page: the glass comes back if it was resting. */
  wake() {
    this.lastUse = performance.now();
    if (this.resting || !this.raf) this.request();
  }

  listen() {
    const passive = { passive: true };
    const canvas = this.canvas;

    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.lost = true;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      canvas.classList.remove('is-live');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.velocity = this.dye = this.pressure = this.divergence = this.curl = this.meter = null;
      try {
        this.setUp();
      } catch {
        this.turnOff();
      }
    });

    // A pointer or a finger: the glass is pushed along its path, harder under a press.
    const move = (event) => {
      this.wake();
      if (this.still || this.warm || !this.size) return;
      const last = this.finger;
      const pressed = event.pointerType !== 'mouse' || event.buttons > 0;
      this.finger = { id: event.pointerId, x: event.clientX, y: event.clientY };
      if (!last || last.id !== event.pointerId) return;
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      if (dx === 0 && dy === 0) return;
      // The app's finger: its path as a share of the screen, times 5200 on the app's grid.
      const push = (5200 / (APP.width * this.zoom)) * this.force * LOOK.touch * (pressed ? 1 : 0.55);
      const x = event.clientX / this.size.w;
      const y = 1 - event.clientY / this.size.h;
      const pending = this.queue.find((s) => s.finger);
      if (pending) {
        pending.x = x;
        pending.y = y;
        pending.dx += dx * push;
        pending.dy -= dy * push;
      } else if (this.queue.length < 24) {
        this.queue.push({ finger: true, x, y, dx: dx * push, dy: -dy * push, radius: T.fingerRadius * this.reach });
      }
    };
    const lift = (event) => {
      if (this.finger && this.finger.id === event.pointerId && event.pointerType !== 'mouse') this.finger = null;
    };
    window.addEventListener('pointermove', move, passive);
    window.addEventListener('pointerdown', (event) => {
      this.wake();
      this.finger = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }, passive);
    window.addEventListener('pointerup', lift, passive);
    window.addEventListener('pointercancel', lift, passive);
    window.addEventListener('keydown', () => this.wake(), passive);

    // The page scrolled: the glass behind is dragged along a little.
    window.addEventListener('scroll', () => {
      this.wake();
      const y = window.scrollY;
      const last = this.scrollAt;
      this.scrollAt = y;
      if (last === null || this.still || this.warm || !this.size) return;
      const fy = clamp(((y - last) / (APP.height * this.zoom)) * T.stirForce, -T.stirMax, T.stirMax) * LOOK.touch * this.force;
      if (fy === 0) return;
      const pending = this.queue.filter((s) => s.stir);
      if (pending.length) {
        const most = T.stirMax * LOOK.touch * this.force;
        for (const s of pending) s.dy = clamp(s.dy + fy, -most, most);
        return;
      }
      for (const x of [0.2, 0.5, 0.8]) this.queue.push({ stir: true, x, y: 0.5, dx: 0, dy: fy, radius: T.stirRadius * this.reach });
    }, passive);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.last = 0;
      } else {
        this.wake();
      }
    });

    // The window changed size: the same field, redrawn, unless its shape changed, when it is made again.
    let timer = 0;
    const resized = () => {
      if (this.lost || this.off || !this.size) return;
      const size = this.measure();
      if (Math.abs(size.w - this.size.w) < 2 && Math.abs(size.h - this.size.h) < 2) return;
      const before = this.size.w / this.size.h;
      const after = size.w / size.h;
      if (Math.abs(after / before - 1) > 0.03 || Math.abs(size.w / this.size.w - 1) > 0.12) {
        this.build();
      } else {
        this.size = { ...this.size, ...size };
        this.canvas.width = size.bw;
        this.canvas.height = size.bh;
        this.needsDraw = true;
        if (!this.warm && this.dye) this.draw();
        this.request();
      }
    };
    window.addEventListener('resize', () => {
      clearTimeout(timer);
      timer = setTimeout(resized, 220);
    }, passive);
  }

  /** The warm wave from a press at a point in the window. */
  wave(clientX, clientY) {
    this.wake();
    if (this.still || this.off || !this.size) return;
    this.waves.push({ x: clientX / this.size.w, y: 1 - clientY / this.size.h, left: T.waveSteps / 60 });
  }

  setLight(light) {
    if (this.light === Boolean(light)) return;
    this.light = Boolean(light);
    this.request();
  }

  setQuiet(quiet) {
    this.quiet = Boolean(quiet);
    this.request();
  }

  setStill(still) {
    this.still = Boolean(still);
    this.lastUse = performance.now();
    this.request();
  }
}

/**
 * The field on a canvas that fills the window, or null where the browser cannot draw it.
 * `light`: the page's appearance. `quiet`: Increase Contrast. `still`: Reduce Motion.
 * `hold`: never rest or step back (for looking at it while building the page).
 */
export function createGlass(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) return null;
  try {
    return new Glass(canvas, gl, options);
  } catch {
    return null;
  }
}
