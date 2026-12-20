import type { Catalog } from "./catalog";
import type { Instant, Night, skyConditions } from "./night";
const D = Math.PI / 180,
  clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x)),
  wrap = (x: number) => ((x % 360) + 360) % 360,
  delta = (x: number) => wrap(x + 180) - 180,
  mix = (x: number, y: number, t: number) => x + (y - x) * t,
  sin = Math.sin,
  cos = Math.cos,
  exp = Math.exp,
  gauss = (x: number) => exp(-x * x);
let seed = 5723579;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
const ns = Float32Array.from({ length: 262144 }, random);
function noise(x: number, y: number) {
  const a = Math.floor(x),
    b = Math.floor(y);
  let u = x - a,
    v = y - b;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  const i = a & 511,
    j = (a + 1) & 511,
    k = (b & 511) * 512,
    l = ((b + 1) & 511) * 512;
  return mix(mix(ns[i + k]!, ns[j + k]!, u), mix(ns[i + l]!, ns[j + l]!, u), v);
}
function turbulence(x: number, y: number) {
  let v = 0,
    f = 0.47;
  for (let i = 0; i < 7; i++) {
    v += (noise(x, y) - 0.5) * f;
    const u = 1.72 * x + 1.17 * y;
    y = -1.17 * x + 1.72 * y + 9;
    x = u + 23;
    f *= 0.69;
  }
  return v;
}
const tw = 1440,
  th = 240;
let dust: Uint8ClampedArray | undefined;
// Procedural luminance and dust lanes in galactic coordinates, not measured surface brightness.
function makeDust() {
  const pixels = new Uint8ClampedArray(tw * th * 4);
  for (let j = 0; j < th; j++)
    for (let i = 0; i < tw; i++) {
      const x = (i - tw / 2) / 4,
        y = (j - th / 2) / 4,
        w = turbulence(x * 0.079, y * 0.142),
        b = y + 3 * w,
        fb = turbulence(x * 0.41 + w * 2, b * 0.58),
        grain = random() - 0.5,
        lump = Math.max(0.1, 1 + 1.9 * w + 1.35 * fb + 0.48 * grain);
      const a = gauss(x / 24),
        disc =
          (0.7 + 0.6 * a) * gauss(b / 9) +
          1.3 * gauss((b - 1) / 5) * gauss((x - 5) / 52) +
          0.28 * gauss(b / 18),
        core = 2.2 * gauss(x / 13) * gauss((b + 1) / 7);
      const width = 1.1 + 1.9 * noise(x * 0.11, 4),
        crack = b + 1.7 * sin(x * 0.127) + w * 4 + fb * 2;
      const dark =
        0.9 * gauss(crack / width) +
        0.73 * gauss((crack - 4 - 1.4 * sin(x * 0.27)) / 1.2) +
        0.7 * gauss((crack + 3.6) / 1.6) * noise(0.22 * x, 2);
      const val = (disc + core) * lump * (1 - clamp(dark + 0.38 * fb, 0, 0.95)),
        o = 4 * (j * tw + i);
      const red = gauss((x - 6) / 28) * gauss(b / 11),
        rosy =
          gauss((x - 7) / 3.1) * gauss((y + 1.6) / 1.6) +
          0.75 * gauss((x - 16) / 5) * gauss((y - 1) / 1.2) +
          0.6 * gauss((x - 79) / 5) * gauss((y + 1) / 3);
      pixels[o] = val * (28 + 13 * red) + rosy * 58;
      pixels[o + 1] = val * (32 + 1 * red) + rosy * 9;
      pixels[o + 2] = val * (45 - 18 * red) + rosy * 11;
      pixels[o + 3] = 255;
    }
  return pixels;
}

export const direction = (a: number) =>
  ["北", "东北", "东", "东南", "南", "西南", "西", "西北"][Math.round(wrap(a) / 45) % 8]!;
export interface Camera {
  az: number;
  alt: number;
  lens: number;
  portrait: boolean;
  follow: boolean;
  rule: boolean;
  names: boolean;
  lines: boolean;
  path: boolean;
  ridge: boolean;
}
export function cameraScale(W: number, H: number, state: Camera) {
  const { lens, portrait } = state;
  let p = Math.max(W / 128, H / 68);
  const alt = clamp(state.alt, 0, lens ? 85 - Math.atan((portrait ? 18 : 12) / lens) / D : 80);
  if (lens) {
    const w = (portrait ? 12 : 18) / lens,
      h = (portrait ? 18 : 12) / lens;
    const extent = Math.atan2(w, cos(alt * D) - h * sin(alt * D)) / D;
    p = Math.min(p, (W / 2 - 12) / extent, (H / 2 - (W < 560 ? 87 : 78)) / (Math.atan(h) / D));
  }
  return { p, alt };
}
export function createRenderer(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const sky = document.createElement("canvas"),
    sc = sky.getContext("2d")!;
  if (!ctx || !sc) throw new Error("浏览器不支持画布");
  const pix = (dust ??= makeDust());
  return function draw(
    state: Camera,
    instant: Instant,
    track: Night["track"],
    weather: ReturnType<typeof skyConditions>,
    catalog: Catalog | undefined,
    quick: boolean,
  ) {
    const W = canvas.clientWidth,
      H = canvas.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { center, sun, moon: luna, phase, rotation: R } = instant;
    const { p, alt } = cameraScale(W, H, state),
      cx = W / 2,
      cy = H / 2,
      az = state.az;
    const clouds = weather.cover ?? 0,
      mist = weather.mist ?? 0;
    const daylight = clamp((sun.altitude + 18) / 25),
      moon = instant.illumination * clamp(luna.altitude / 18);
    const fade =
      (1 - clouds) * (1 - 0.88 * mist) * (1 - 0.7 * moon) * (1 - 0.985 * Math.sqrt(daylight));
    function project(a: number, h: number): [number, number] {
      return [cx + delta(a - az) * p, cy - (h - alt) * p];
    }
    function coord({ x, y, z }: { x: number; y: number; z: number }): [number, number] {
      const n = R[0]! * x + R[3]! * y + R[6]! * z,
        e = -(R[1]! * x + R[4]! * y + R[7]! * z),
        u = R[2]! * x + R[5]! * y + R[8]! * z;
      return project(Math.atan2(e, n) / D, Math.asin(clamp(u, -1, 1)) / D);
    }
    function glow(x: number, y: number, r: number, c: string) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, c);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    function atmosphere(quick: boolean) {
      const factor = Math.min(quick ? 0.53 : 1.12, (quick ? 520 : 1280) / W),
        X = Math.round(W * factor),
        Y = Math.round(H * factor);
      if (sky.width !== X || sky.height !== Y) {
        sky.width = X;
        sky.height = Y;
      }
      const im = sc.createImageData(X, Y),
        px = im.data,
        x0 = az - cx / p,
        y0 = alt + cy / p;
      const a = new Float64Array(X),
        b = new Float64Array(X),
        amb = new Float64Array(X);
      for (let i = 0; i < X; i++) {
        const lon = x0 + (i * W) / X / p;
        a[i] = sin(D * lon);
        b[i] = cos(D * lon);
        amb[i] = 0.6 + 0.9 * gauss(delta(lon - sun.azimuth) / 44) * daylight;
      }
      for (let j = 0; j < Y; j++) {
        const h = y0 - (j * H) / Y / p,
          u = sin(h * D),
          v = cos(h * D),
          haze = gauss((h - 1) / 14),
          air = gauss(h / 33),
          warm = gauss((h - 2) / 7),
          k = clamp((h - 1) / 22),
          fog = clouds * gauss(h / 36) + mist * gauss(h / 18);
        for (let i = 0; i < X; i++) {
          const n = b[i]! * v,
            e = a[i]! * v;
          // Inverse J2000 -> horizon rotation, for each direction in the panorama.
          const x = R[0]! * n - R[1]! * e + R[2]! * u,
            y = R[3]! * n - R[4]! * e + R[5]! * u,
            z = R[6]! * n - R[7]! * e + R[8]! * u;
          const gb = -0.86767 * x - 0.19808 * y + 0.45598 * z;
          let r = 0,
            g = 0,
            bl = 0;
          if (Math.abs(gb) < 0.5 && h > 0) {
            const gl =
              Math.atan2(
                0.49411 * x - 0.44483 * y + 0.74698 * z,
                -0.05488 * x - 0.87344 * y - 0.48384 * z,
              ) / D;
            const o =
              4 * (Math.floor(120 + (Math.asin(gb) * 4) / D) * tw + Math.floor(720 + gl * 4));
            const bright = fade * (0.45 + 0.55 * k);
            r = pix[o]! * bright;
            g = pix[o + 1]! * bright;
            bl = pix[o + 2]! * bright;
          }
          const grain = (ns[(i + 1237 * j) & 262143]! - 0.5) * 10,
            uv = amb[i]!,
            f = uv * haze,
            veil = fog * (0.15 + noise((i * 8) / X + az * 0.05, h * 0.19) * 0.85) * 43;
          const gray = grain + veil + moon * 19;
          const o = (i + j * X) * 4;
          if (h > 90 || Math.abs(((i * W) / X - cx) / p) > 180) {
            px[o] = 6;
            px[o + 1] = 13;
            px[o + 2] = 35;
            px[o + 3] = 255;
            continue;
          }
          px[o] = 6 + air * 20 + f * 106 + warm * uv * 67 + daylight * (48 + air * 67) + gray + r;
          px[o + 1] =
            13 +
            air * 28 +
            f * 62 +
            warm * uv * 37 +
            daylight * (85 + air * 23) +
            gray +
            g +
            moon * 9;
          px[o + 2] = 35 + air * 40 + f * 47 + daylight * 108 + gray + bl + moon * 21;
          px[o + 3] = 255;
        }
      }
      sc.putImageData(im, 0, 0);
      ctx.drawImage(sky, 0, 0, W, H);
    }
    function textAt(
      s: string,
      x: number,
      y: number,
      color = "#e3eafa",
      size = 12,
      align: CanvasTextAlign = "center",
    ) {
      ctx.font = "500 " + size + 'px "Segoe UI","Microsoft YaHei",sans-serif';
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      ctx.fillStyle = color;
      ctx.shadowColor = "#080e20";
      ctx.shadowBlur = 4;
      ctx.fillText(s, x, y);
      ctx.shadowBlur = 0;
    }
    function strokeLine(x1: number, y1: number, x2: number, y2: number, c: string, z = 1) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = c;
      ctx.lineWidth = z;
      ctx.stroke();
    }
    function disc(x: number, y: number, r: number, c: string) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = c;
      ctx.fill();
    }
    function stars() {
      if (catalog) {
        if (state.lines) {
          const points = catalog.vertices.map(coord);
          for (const line of catalog.lines)
            for (let j = 1; j < line.length; j++) {
              const a = points[line[j - 1]!]!,
                b = points[line[j]!]!;
              if (Math.abs(a[0] - b[0]) < 130 * p && Math.max(a[1], b[1]) <= cy + alt * p)
                strokeLine(...a, ...b, "#a5cded8c", 1.05);
            }
        }
        const labels: [number, number][] = [];
        const limit = 6.85 - 4.5 * moon - 7 * daylight - 2.5 * clouds - 2 * mist;
        for (const star of catalog.stars) {
          if (star.mag > limit) break;
          const [x, y] = coord(star);
          if (x < 0 || x > W || y < 0 || y > H || y > cy + alt * p) continue;
          const rad = clamp(2.2 - 0.3 * star.mag, 0.42, 2.55);
          ctx.globalAlpha = clamp(fade * 1.35 * (1 - 0.08 * star.mag));
          if (star.mag < 2.7) glow(x, y, rad * 6, "#b8d9ff75");
          if (rad < 0.8) {
            ctx.fillStyle = star.color;
            ctx.fillRect(x, y, rad * 2, rad * 2);
          } else disc(x, y, rad, star.color);
          if (rad > 1.86) {
            strokeLine(x - 5, y, x + 5, y, "#fff8dc7a", 0.65);
            strokeLine(x, y - 5, x, y + 5, "#fff8dc7a", 0.65);
          }
          ctx.globalAlpha = 1;
          if (
            state.names &&
            fade > 0.06 &&
            star.name &&
            x > 32 &&
            x < W - 32 &&
            y > (W < 560 ? 96 : 66) &&
            y < H - 103 &&
            labels.every((a) => Math.abs(a[0] - x) > 54 || Math.abs(a[1] - y) > 26)
          ) {
            labels.push([x, y]);
            textAt(star.name, x, y + 16, "#e3e8f5", 11);
          }
        }
      }
      for (const body of [sun, luna]) {
        const [x, y] = project(body.azimuth, body.altitude);
        if (body.altitude < 0 || x < -100 || x > W + 100) continue;
        if (body === sun) {
          glow(x, y, 100, "#fff9b2");
          disc(x, y, 7, "#fff6dd");
          continue;
        }
        const r = 8;
        glow(x, y, 100, "rgba(183,213,254," + (0.14 + 0.4 * moon) + ")");
        glow(x, y, 22, "#feffeb80");
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.atan2(luna.altitude - sun.altitude, delta(sun.azimuth - luna.azimuth)));
        disc(0, 0, r, "#485371");
        ctx.beginPath();
        ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
        ctx.ellipse(
          0,
          0,
          Math.max(0.001, r * Math.abs(cos(phase * D))),
          r,
          0,
          Math.PI / 2,
          -Math.PI / 2,
          cos(phase * D) > 0,
        );
        ctx.fillStyle = "#fffce5";
        ctx.fill();
        ctx.restore();
        if (state.names) textAt("月亮", x, y + 22);
      }
    }
    function ridge(a: number, i: number) {
      let v = 0;
      for (let k = 0; k < 8; k++)
        v += (noise(wrap(a) * 0.061 * 2 ** k, 8 + 19 * i) - 0.5) * 6.4 * 0.57 ** k;
      return (
        [9, 6.5, 4, 1][i]! +
        v +
        gauss(delta(a - 136) / 8) * (i === 3 ? 12 : 5) +
        gauss(delta(a - 222) / 11) * (i === 3 ? 10 : 4) -
        gauss(delta(a - 173) / 16) * 2
      );
    }
    function mountains() {
      const horizon = cy + alt * p;
      if (!state.ridge) {
        ctx.fillStyle = "#090f1d";
        ctx.fillRect(0, horizon, W, H);
        return;
      }
      const hues = [
        [70, 67, 91],
        [44, 46, 70],
        [24, 30, 51],
        [8, 14, 28],
      ];
      for (let i = 0; i < 4; i++) {
        const yAt = (x: number) => horizon - ridge(az + (x - cx) / p, i) * p;
        const color = hues[i]!.map((c) => Math.round(c * (1 + daylight * 0.49)));
        const g = ctx.createLinearGradient(0, horizon - 16 * p, 0, horizon + 4 * p);
        g.addColorStop(0, "rgb(" + color + ")");
        g.addColorStop(1, "rgb(" + color.map((x) => Math.floor(x * (i === 3 ? 0.58 : 1.31))) + ")");
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (let x = 0; x <= W + 2; x += 1.25) ctx.lineTo(x, yAt(x));
        ctx.lineTo(W, H);
        ctx.fillStyle = g;
        ctx.fill();
        if (i === 3) {
          const left = az - cx / p;
          ctx.fillStyle = "#080f1f";
          for (let j = Math.floor(left * 5); j < (left + W / p) * 5; j++) {
            const X = (j / 5 - left) * p,
              Y = yAt(X),
              r = p * (0.26 + noise(j * 0.6, 11) ** 2 * 1.6);
            ctx.beginPath();
            ctx.moveTo(X - r * 0.23, Y + 4);
            ctx.lineTo(X, Y - r);
            ctx.lineTo(X + r * 0.23, Y + 4);
            ctx.fill();
          }
        }
      }
    }
    const gold = "#ffb572";
    function guide() {
      const a = project(center.azimuth, center.altitude),
        [x, y] = a;
      if (state.path) {
        ctx.beginPath();
        let prev = null;
        for (const v of track) {
          const [X, Y] = project(v.azimuth, v.altitude);
          if (v.altitude < 0) {
            prev = null;
            continue;
          }
          if (prev === null || Math.abs(prev - X) > p * 15) ctx.moveTo(X, Y);
          else ctx.lineTo(X, Y);
          prev = X;
        }
        ctx.strokeStyle = "#ffd3a7ae";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
        for (let i = 0; i < track.length; i += 12) {
          const v = track[i]!,
            [X, Y] = project(v.azimuth, v.altitude);
          if (v.altitude > 0 && Math.abs(X - x) > 11) disc(X, Y, 2.1, "#ffce93");
        }
      }
      if (center.altitude > 0 && y > 5 && y < H - 72 && x > 0 && x < W) {
        glow(x, y, 16, "#ffad4280");
        disc(x, y, 3.2, "#ffc47b");
        ctx.strokeStyle = gold;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.stroke();
        const sign = x > W - 91 ? -1 : 1;
        strokeLine(x + sign * 7, y - 7, x + sign * 22, y - 24, gold);
        strokeLine(x + sign * 22, y - 24, x + sign * 29, y - 24, gold);
        textAt("银心", x + sign * 34, y - 25, "#ffe4bc", 13, sign === 1 ? "left" : "right");
      }
    }
    function frameBox() {
      if (!state.lens) return;
      const f = state.lens,
        w = (state.portrait ? 12 : 18) / f,
        h = (state.portrait ? 18 : 12) / f;
      const point = (x: number, y: number) => {
        const u = sin(alt * D) + y * cos(alt * D),
          n = cos(alt * D) - y * sin(alt * D);
        return project(az + Math.atan2(x, n) / D, Math.atan2(u, Math.hypot(n, x)) / D);
      };
      const path = new Path2D();
      const trace = (x0: number, y0: number, x1: number, y1: number, g: Path2D) => {
        for (let i = 0; i <= 48; i++) g.lineTo(...point(mix(x0, x1, i / 48), mix(y0, y1, i / 48)));
      };
      path.moveTo(...point(-w, h));
      trace(-w, h, w, h, path);
      trace(w, h, w, -h, path);
      trace(w, -h, -w, -h, path);
      trace(-w, -h, -w, h, path);
      path.closePath();
      const outer = new Path2D(path);
      outer.rect(0, 0, W, H);
      ctx.fillStyle = "#03061184";
      ctx.fill(outer, "evenodd");
      ctx.strokeStyle = "#fffbebdc";
      ctx.lineWidth = 1.25;
      ctx.stroke(path);
      for (const i of [-1, 1]) {
        const g = new Path2D();
        g.moveTo(...point(-w, (i * h) / 3));
        trace(-w, (i * h) / 3, w, (i * h) / 3, g);
        g.moveTo(...point((w * i) / 3, h));
        trace((w * i) / 3, h, (w * i) / 3, -h, g);
        ctx.strokeStyle = "#ffffff4d";
        ctx.lineWidth = 0.8;
        ctx.stroke(g);
      }
      strokeLine(cx - 6, cy, cx + 6, cy, "#ffffffbb");
      strokeLine(cx, cy - 6, cx, cy + 6, "#ffffffbb");
      textAt(
        f +
          " mm  ·  " +
          Math.round((2 * Math.atan(w)) / D) +
          "° × " +
          Math.round((2 * Math.atan(h)) / D) +
          "°",
        cx,
        H - 67,
        "#fff2dc",
        12,
      );
    }
    function overlays() {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      for (const [i, c] of [
        [0, "#030917bd"],
        [0.2, "#03091700"],
        [0.69, "#03091700"],
        [1, "#030817fa"],
      ] as const)
        g.addColorStop(i, c);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      if (state.rule) {
        const edge = W < 560 ? 6 : Math.max(156, W * 0.22),
          top = W < 560 ? 78 : 39;
        for (let i = 0; i < 360; i += 5) {
          const x = project(i, 0)[0];
          if (x < edge || x > W - edge) continue;
          const major = i % (p < 3.7 ? 45 : 15) === 0;
          strokeLine(x, top, x, top + (major ? 8 : 4), major ? "#edeffcaa" : "#edeffc66");
          if (major && x > edge + 24 && x < W - edge - 24)
            textAt(
              i % 45 === 0 ? direction(i) + " " + i + "°" : i + "°",
              x,
              top - 12,
              i % 45 === 0 ? "#ffc381" : "#e1e7f6",
              11.5,
            );
        }
        ctx.fillStyle = gold;
        ctx.beginPath();
        ctx.moveTo(cx - 4, top + 16);
        ctx.lineTo(cx, top + 10);
        ctx.lineTo(cx + 4, top + 16);
        ctx.fill();
        if (W > 535)
          for (let a = 0; a <= 90; a += 15) {
            const y = project(az, a)[1];
            if (y > 82 && y < H - 82) {
              strokeLine(0, y, 10, y, "#ffffff80");
              textAt(a + "°", 15, y, "#e3e8f6", 11, "left");
            }
          }
      }
    }
    atmosphere(quick);
    stars();
    guide();
    mountains();
    frameBox();
    overlays();
  };
}
