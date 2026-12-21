const { sin, cos, PI, min, max, exp } = Math;
const ink = "#14374c",
  cream = "#fffbdd",
  gold = "#ffbd35",
  red = "#fa503e";
function sat(x: number) {
  return min(1, max(0, x));
}
function smooth(v: number) {
  const x = sat(v);
  return x * x * (3 - 2 * x);
}
// A nibble, a sustained run and a brief second tug. The line reacts before the angler.
// Each entry is [start in seconds, duration in seconds, pull strength].
const bites = [
  [0.42, 0.49, 0.48],
  [1.1, 1.07, 1],
  [2.42, 0.53, 0.68],
  [3.77, 1.25, 0.97],
  [5.08, 0.46, 0.48],
];
function tension(t: number) {
  const z = ((t % 6.3) + 6.3) % 6.3;
  let f = 0;
  for (const [at, d, k] of bites) {
    const u = (z - at) / d;
    if (u >= 0 && u < 1) f += k * smooth(u / 0.19) * (1 - smooth((u - 0.5) / 0.5)) * (0.96 + 0.04 * sin(22 * u));
  }
  return f;
}
export function fishingScene(c: CanvasRenderingContext2D) {
  function paint(d: string, f: string | CanvasGradient | null, s?: string, w = 1) {
    const p = new Path2D(d);
    if (f) {
      c.fillStyle = f;
      c.fill(p);
    }
    if (s) {
      c.strokeStyle = s;
      c.lineWidth = w;
      c.stroke(p);
    }
  }
  function line(x: number, y: number, u: number, v: number, s: string, w = 1) {
    paint("M" + x + " " + y + "L" + u + " " + v, null, s, w);
  }
  function oval(x: number, y: number, w: number, h: number, f: string | CanvasGradient | null, s?: string, l = 1) {
    c.beginPath();
    c.ellipse(x, y, w, h, 0, 0, 2 * PI);
    if (f) {
      c.fillStyle = f;
      c.fill();
    }
    if (s) {
      c.lineWidth = l;
      c.strokeStyle = s;
      c.stroke();
    }
  }
  function grad(x: number, y: number, u: number, v: number, colors: string[]) {
    const g = c.createLinearGradient(x, y, u, v);
    colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
    return g;
  }
  function local(x: number, y: number, a: number, draw: () => void) {
    c.save();
    c.translate(x, y);
    c.rotate(a);
    draw();
    c.restore();
  }
  function spray(x: number, y: number, age: number, k: number, water: string) {
    if (age < 0 || age > 0.58 || k < 0.04) return;
    const t = age / 0.58;
    c.save();
    c.globalAlpha = 1 - smooth((t - 0.47) / 0.53);
    for (let i = 0; i < 7; i++) {
      const r = (i % 2 ? 1 : -1) * (2 + ((i * 7) % 11) * t * 1.34) * k,
        h = 4 * t * (1 - t) * (5 + (i % 3) * 4) * k;
      const px = x + r,
        py = y - h + 5 * t * t;
      line(px, py, px + r * 0.08, py + (t - 0.43) * 5, water, i % 2 ? 1.25 : 1.65);
    }
    c.restore();
  }
  function waterline(t: number, x: number, p: number, lift: number, water: string) {
    const y = 38.5;
    oval(44, 40, 43, 4, "#66cbd232");
    for (let i = 0; i < 6; i++) {
      const u = 5 + i * 14 + sin(t * 2 + i) * 2,
        v = 41 + (i % 3) * 1.65;
      line(u, v, u + 5 + (i % 2) * 4, v, water, 0.9);
    }
    for (let j = 0; j < 2; j++) {
      const z = (t * 0.86 + j * 0.5) % 1;
      c.save();
      c.globalAlpha = (1 - z) * 0.8 * (1 - lift);
      oval(x, y + 1, 5 + z * 10, 1.35 + z * 3, null, water, 1.2);
      c.restore();
    }
    for (const [at, , k] of bites) spray(69 + 9 * k, y, (t % 6.3) - at - 0.09, k * (1 - lift), water);
    if (p > 0.2) {
      line(x - 6, y - 1, x - 11 - 4 * p, y - 3 * p, water, 1.25);
      line(x - 7, y + 1, x - 14 - 2 * p, y + 1, water, 0.95);
    }
  }
  function angler(t: number, p: number, brace: number, lift: number, wire: string) {
    const roll = 0.027 * sin(2.9 * t) + 0.078 * p - 0.05 * brace - 0.07 * lift;
    const bob = 0.64 * sin(3.8 * t) + 1.35 * p - 0.8 * brace;
    const lean = 0.13 * p - 0.42 * brace - 0.22 * lift;
    let handX = 0,
      handY = 0;
    local(24, 34 + bob, roll, () => {
      paint("M-18 -4v-5h7v6", ink, ink);
      paint("M-17 -8h5v2h-5z", "#6c92a4");
      local(-2, -3, lean, () => {
        // Coat, windblown scarf and knitted hat
        paint("M-4 -9Q-9 " + (-12 + sin(8 * t)) + " -13 " + (-9 + 1.5 * sin(7 * t)) + "l2 1 -1 2q6 -3 10 0", red);
        paint("M-7 1 Q-7 -9 -3 -10L2 -10Q6 -8 6 1Z", grad(-6, -5, 5, -5, ["#ef8118", "#ffcf46", "#ffe98a"]), ink, 1.15);
        paint("M-5 -18Q-2 -24 4 -19Q7 -18 6 -14L7 -13 6 -12Q6 -9 1 -9L-4 -11Z", "#ffd599", ink, 1.1);
        paint("M-5 -17L1 -17 -1 -13 -1 -11 -5 -12Z", ink);
        oval(3.7, -14, 0.8, 1.1, ink);
        line(1.2, -12.4, 2.5, -12.4, "#f29364", 1.2);
        paint("M-7 -16Q-7 -23 0 -23Q5 -23 6 -17Z", gold, ink, 1.2);
        paint("M-7 -18L6 -19 8 -16 -7 -15Z", "#f59d23", ink, 1.1);
        line(-2.8, -21.4, -0.2, -21.8, "#fff49e", 1.35);
        paint("M-5 -11Q1 -9 4 -10L4 -7 -5 -8Z", red, ink, 0.75);
        line(1, 0, 9, 0, ink, 4.3);
      });
      const hx = 8 + lean * 12 + 1.5 * p,
        hy = -9 - 3.4 * brace - 2 * lift + 1.6 * p;
      const sx = -2 + lean * 6,
        sy = -8;
      const arm = "M" + sx + " " + sy + "Q" + (hx - 6) + " " + (hy + 6) + " " + hx + " " + hy;
      paint(arm, null, ink, 5.2);
      paint(arm, null, gold, 3.2);
      oval(hx, hy, 2.1, 2.1, "#ffdbad", ink, 0.9);
      handX = 24 + hx * cos(roll) - hy * sin(roll);
      handY = 34 + bob + hx * sin(roll) + hy * cos(roll);
      paint(
        "M-21 -4 Q0 -2 21 -6Q18 3 12 5H-14Q-19 4 -21 -4Z",
        grad(0, -5, 0, 5, ["#1689a2", "#176279", "#133650"]),
        ink,
        1.35,
      );
      paint("M-20 -3 Q0 -1 20 -5L19 -2Q-4 1 -19 -1Z", cream);
      paint("M-14 2L12 1", null, "#47b9be", 1.25);
      oval(12, -0.2, 2.5, 2.5, cream, ink, 0.7);
      oval(12, -0.2, 1.2, 1.2, red);
    });
    const tx = 56 + 8 * p - 6 * brace - 4 * lift,
      ty = 8.4 + 15 * p - 3 * brace - 3 * lift + sin(3 * t) * 0.55;
    const control = 1 + 12 * p - 2.6 * brace - 2 * lift;
    const rod = `M${handX} ${handY} C${handX + 9} ${control} ${tx - 6} ${control - 1} ${tx} ${ty}`;
    paint(rod, null, wire, 1.85);
    paint(rod, null, "#df962d", 0.85);
    line(handX - 3.5, handY + 5, handX + 2, handY - 3, ink, 2.6);
    oval(handX + 2.4, handY + 1.7, 2.1, 2.1, "#edf5f5", ink, 1);
    oval(tx, ty, 1.18, 1.18, wire);
    return [tx, ty];
  }
  function drawFloat(x: number, y: number, a: number, tx: number, ty: number, p: number, wire: string) {
    const topX = x + 11 * sin(a),
      topY = y - 11 * cos(a);
    const midX = (topX + tx) / 2 - 4 * (1 - p);
    const midY = (topY + ty) / 2 + 3 * (1 - p);
    paint(`M${tx} ${ty}Q${midX} ${midY} ${topX} ${topY}`, null, wire);
    c.save();
    c.beginPath();
    c.rect(0, 0, 96, 39.6);
    c.clip();
    local(x, y, a, () => {
      line(0, -11, 0, -5, ink, 1.65);
      line(0, -11.4, 0, -9.8, red, 2);
      oval(0, -2.8, 4, 5.4, "#fff9ea", ink, 1.1);
      paint("M-3.55 -3Q-3.55 -7.7 0 -7.7T3.55 -3Z", "#ff5136");
      line(-3.6, -2.8, 3.6, -2.8, ink, 1.25);
      line(-1.7, -5, -1, -6, "#ffd5a6", 1.3);
    });
    c.restore();
  }
  function fish(x: number, y: number, a: number, scale: number, t: number) {
    local(x, y, a, () => {
      c.scale(scale, scale);
      const yellow = grad(0, -7, 0, 7, ["#ffdd66", "#ffa821", "#ffc542"]);
      local(31, 0, 0.12 * sin(t * 10), () => paint("M-2 -1Q3 -2 9 -6.8L6 0 9 6.8Q4 3 -2 1Z", yellow, ink, 1.05));
      paint("M9 -4L14 -8 14 -5 21 -7 23 -3M15 4L20 7 21 3Z", "#277c8b", ink, 0.9);
      paint(
        "M0 0Q8 -8 19 -5Q24 -4 31 -1.4V1.3Q24 3 18 5C10 7 4 4 0 0Z",
        grad(0, -5.5, 0, 5.6, ["#0e4368", "#258ba1", "#95d8d9", "#fffede", "#afd1dc"]),
        ink,
        1.15,
      );
      paint("M2 -.6Q11 -2 31 0", null, "#ffd453", 1.4);
      paint("M10 -3Q13 0 10 3M1 1l4 .4", null, ink, 0.8);
      paint("M13 .5L21 2 15 3Z", "#376883");
      oval(6, -1, 1.9, 1.9, ink, cream, 0.85);
      oval(5.6, -1.5, 0.5, 0.5, "white");
    });
  }
  // Work in a 96 × 48 local coordinate system at four times display resolution.
  return function draw(elapsed: number, still: boolean, caught?: { length: number; age: number }) {
    const age = caught?.age ?? 0;
    const release = caught ? (still ? 1 : smooth(age / 0.37)) : 0;
    const t = still ? 0.55 : elapsed;
    const p = tension(t) * (1 - release),
      brace = tension(t - 0.16) * (1 - release);
    const water = "#2494ad",
      wire = "#21485a";
    c.setTransform(4, 0, 0, 4, 0, 0);
    c.clearRect(0, 0, 96, 48);
    c.lineJoin = "round";
    c.lineCap = "round";
    const x = 68 + 10 * p + 1.4 * sin(t * 3.5),
      y = 37.2 + 7.2 * p + 0.85 * sin(t * 4) - max(0, brace - p) * 3.6;
    waterline(t, x, p, release, water);
    const [tx, ty] = angler(t, p, brace, release, wire);
    if (!caught) {
      drawFloat(x, y, 0.08 * sin(t * 4) - 0.53 * p + 0.34 * brace, tx, ty, p, wire);
      paint("M" + (x - 7) + " 39q6 2.5 14 0", null, water, 1.35);
    } else {
      const origin = 68 + 10 * tension(elapsed - age) + 1.4 * sin((elapsed - age) * 3.5);
      const flight = still ? 1 : sat(age / 0.58),
        arc = sin(PI * flight),
        fx = origin + (54 - origin) * smooth(flight),
        fy = 38 - 21 * smooth(flight) - 13 * arc;
      const wobble = still ? 0 : 0.36 * exp(-3 * age) * sin(13 * age);
      line(tx, ty, fx, fy, wire, 1);
      if (!still) spray(origin, 37, age, 1.25, water);
      c.save();
      c.beginPath();
      c.rect(0, 0, 96, 39.5 + 8 * release);
      c.clip();
      fish(
        fx,
        fy,
        0.52 + 0.82 * (1 - flight) + wobble,
        0.32 * (1 - release) + release * (0.57 + 0.0043 * caught.length),
        still ? 0 : age,
      );
      c.restore();
      if (!still && age < 0.94) {
        c.save();
        c.globalAlpha = sin((PI * age) / 0.94);
        for (const [u, v] of [
          [77, 9],
          [87, 17],
          [51, 29],
        ]) {
          const s = 2.5 * sin((PI * age) / 0.94);
          line(u - s, v, u + s, v, "#ffac1a", 1.3);
          line(u, v - 1.4 * s, u, v + 1.4 * s, "#ffac1a", 1.3);
        }
        c.restore();
      }
    }
    paint("M3 39q5 2 10 0t10 0t11 0t11 0", null, water, 1.45);
  };
}
