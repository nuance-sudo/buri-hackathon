type Vertex = [forward: number, across: number, height: number];
type Pixel = [x: number, y: number, depth: number];
type Project = (point: Vertex) => Pixel;

export function miniatureView(pitch: number) {
  const sin = Math.sin(pitch * Math.PI / 180);
  const cos = Math.cos(pitch * Math.PI / 180);
  return (dx: number, dy: number): Project => {
    const angle = Math.atan2(dy / cos, dx);
    const x = Math.cos(angle), y = Math.sin(angle);
    return ([f, a, h]) => [f * x - a * y, (f * y + a * x) * cos - h * sin, (f * y + a * x) * sin + h * cos];
  };
}

function polygon(ctx: CanvasRenderingContext2D, points: Pixel[], color: string | CanvasGradient) {
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function dot(ctx: CanvasRenderingContext2D, [x, y]: Pixel, radius: number, color: string, squash = 1) {
  ctx.beginPath();
  ctx.ellipse(x, y, radius, radius * squash, 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function stroke(ctx: CanvasRenderingContext2D, points: Pixel[], width: number, color: string) {
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

type TramFace = { points: Pixel[]; paint: () => void };

// Octagonal ends and a narrower roof approximate a low-floor tram at icon scale.
const tramOutline = [[-12, -2.5], [-10.5, -4], [10.5, -4], [12, -2.5],
  [12, 2.5], [10.5, 4], [-10.5, 4], [-12, 2.5]];

export function drawTram(ctx: CanvasRenderingContext2D, project: Project, accent: string, lamps: boolean) {
  const faces: TramFace[] = [];
  const face = (vertices: Vertex[], paint: (points: Pixel[]) => void) => {
    const points = vertices.map(project);
    const [a, b, c] = points;
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 1e-6) return;
    faces.push({ points, paint: () => paint(points) });
  };
  const surface = (points: Vertex[], color: string) => polygon(ctx, points.map(project), color);
  const roof = tramOutline.map(([x, y]): Vertex => [x * .93, y * .88, 5.2]);
  surface(tramOutline.map(([x, y]) => [x, y * 1.12, 0]), "#08152188");
  if (lamps) {
    const [x1, y1] = project([11, 0, 0]), [x2, y2] = project([28, 0, 0]);
    const beam = ctx.createLinearGradient(x1, y1, x2, y2);
    beam.addColorStop(0, "#fff1ac94");
    beam.addColorStop(1, "#fff1ac00");
    const footprint: Vertex[] = [[11, -2.1, 0], [28, -6.5, 0], [28, 6.5, 0], [11, 2.1, 0]];
    polygon(ctx, footprint.map(project), beam);
  }
  for (const [i, [x, y]] of tramOutline.entries()) {
    const j = (i + 1) % tramOutline.length;
    const [nx, ny] = tramOutline[j];
    const at = (t: number, height: number): Vertex => {
      const inset = height / 5.2;
      return [(x + (nx - x) * t) * (1 - .07 * inset), (y + (ny - y) * t) * (1 - .12 * inset), height];
    };
    const panel = (t0: number, t1: number, z0: number, z1: number, color: string) =>
      surface([at(t0, z0), at(t1, z0), at(t1, z1), at(t0, z1)], color);
    face([at(0, .45), at(1, .45), roof[j], roof[i]], points => {
      polygon(ctx, points, i < 4 ? "#dbe7e9" : "#a6bbc2");
      panel(0, 1, .45, 1.1, "#263a47");
      panel(0, 1, 1.1, 2.05, accent);
      if (i === 1 || i === 5) {
        panel(.035, .965, 2.28, 4.47, "#152b3b");
        for (const t of [.07, .23, .4, .57, .74, .9]) {
          panel(t, t + .055, 2.47, 4.14, lamps ? "#dac28c" : "#7096a4");
        }
        for (const t of [.18, .72]) {
          panel(t, t + .11, 1.12, 4.42, "#233d4c");
          panel(t + .012, t + .099, 2.12, 4.11, lamps ? "#cfb47c" : "#597c8a");
          panel(t + .052, t + .06, 1.14, 4.41, "#293f4a");
        }
      } else {
        panel(.045, .955, 2.7, 4.6, "#203747");
        panel(.12, .88, 4.2, 4.45, "#88a7b5");
        if (i === 3 || i === 7) {
          const front = i === 3;
          const light = front ? (lamps ? "#fff4b5" : "#e5f6f9") : "#f37a62";
          for (const t of [.17, .73]) panel(t, t + .1, 1.67, 2.24, light);
          panel(.34, .66, 3.6, 4.05, "#d8ab55");
        }
      }
    });
  }
  face(roof, points => {
    // Keep the route color and cab end visible from directly overhead.
    polygon(ctx, points, accent);
    surface(tramOutline.map(([x, y]) => [x * .89, y * .72, 5.21]), "#dae7ea");
    surface([[8, -2.7, 5.22], [9.9, -2.1, 5.22], [9.9, 2.1, 5.22], [8, 2.7, 5.22]], "#234252");
    surface([[-9, -2.6, 5.22], [7.5, -2.6, 5.22], [7.5, 2.6, 5.22], [-9, 2.6, 5.22]], "#b0c4cb");
    surface([[-7.6, -1.7, 5.24], [-3.3, -1.7, 5.24], [-3.3, 1.7, 5.24], [-7.6, 1.7, 5.24]], "#67818e");
    for (const x of [-6.8, -5.8, -4.8]) {
      stroke(ctx, [project([x, -1.2, 5.25]), project([x, 1.2, 5.25])], .35, "#a8bac3");
    }
    surface([[-1.9, -1.5, 5.24], [2.7, -1.5, 5.24], [2.7, 1.5, 5.24], [-1.9, 1.5, 5.24]], "#66808b");
    const pantograph: Vertex[] = [[-1.8, 0, 5.3], [.8, 0, 6.8], [-.45, 0, 8.05]];
    stroke(ctx, pantograph.map(project), .7, "#263f4b");
    stroke(ctx, [project([-.45, -1.25, 8.05]), project([-.45, 1.25, 8.05])], .7, "#384956");
  });
  const depth = (f: TramFace) => f.points.reduce((sum, p) => sum + p[2], 0) / f.points.length;
  faces.sort((a, b) => depth(a) - depth(b));
  for (const f of faces) f.paint();
}

const skinTones = ["#efc4a2", "#c38c67", "#e3ad88", "#a97251"];
const hairTones = ["#20323d", "#644536", "#33343b", "#35292a"];

export function drawPedestrian(ctx: CanvasRenderingContext2D, project: Project, coat: string, phase: number, style: number) {
  const skin = skinTones[style % skinTones.length];
  const hair = hairTones[style % hairTones.length];
  const sway = .8 * Math.sin(phase);
  const bob = .28 * Math.abs(sway);
  const shadow = project([0, 0, 0]);
  dot(ctx, shadow, 2.2, "#07151f77", .5);
  const pieces: Array<{ depth: number; paint: () => void }> = [];
  const joint = (p: Vertex, radius: number, color: string, detail?: () => void) => {
    const pixel = project(p);
    pieces.push({ depth: pixel[2], paint: () => { dot(ctx, pixel, radius, color); detail?.(); } });
  };
  const limb = (from: Vertex, to: Vertex, width: number, color: string, tip: string, tipWidth: number) => {
    const a = project(from), b = project(to);
    pieces.push({ depth: (a[2] + b[2]) / 2, paint: () => {
      stroke(ctx, [a, b], width, color);
      dot(ctx, b, tipWidth, tip);
    } });
  };
  for (const side of [-1, 1]) {
    const swing = side * sway;
    limb([0, side * .62, 3.15 + bob], [swing * 2, side * .63, .47 + Math.max(0, swing * .85)], 1.32,
      style % 2 ? "#698398" : "#536f80", "#eaf2e7", .55);
    limb([0, side * 1.19, 5.82 + bob], [-swing * 1.55, side * 1.37, 3.63 + bob], 1,
      coat, skin, .49);
  }
  const shoulders = project([0, 0, 5.75 + bob]);
  const waist = project([0, 0, 3.45 + bob]);
  pieces.push({ depth: (shoulders[2] + waist[2]) / 2, paint: () => {
    stroke(ctx, [waist, shoulders], 2.75, "#1f3c46");
    stroke(ctx, [waist, shoulders], 2.34, coat);
    if (style % 3 === 0) {
      const bag = project([-.67, .75, 4.46 + bob]);
      const strap = project([.14, -.65, 5.83 + bob]);
      stroke(ctx, [strap, bag], .4, "#263945");
      dot(ctx, bag, .77, "#405966");
    }
  } });
  joint([0, 0, 7.45 + bob], 1.46, skin, () => {
    dot(ctx, project([-.34, 0, 7.96 + bob]), 1.27, hair, .82);
  });
  pieces.sort((a, b) => a.depth - b.depth);
  for (const piece of pieces) piece.paint();
}
