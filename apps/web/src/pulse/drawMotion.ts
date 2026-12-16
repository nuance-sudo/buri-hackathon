import { cityLighting } from "./lighting.js";
import type { Map as CityMap } from "maplibre-gl";
import { pedestrians, schedule, vehicles, walker } from "./motion.js";
import type { Point } from "./motion.js";

const paint = ["#ffb755", "#65dafa", "#fd8e80", "#b8e980", "#c3a4ff", "#f8cc63"];

export function draw(ctx: CanvasRenderingContext2D, map: CityMap, people: ReturnType<typeof pedestrians>,
              runs: ReturnType<typeof schedule>, hour: number, elapsed: number, serviceSeconds: number,
              previous?: typeof people, mix = 1) {
  const { clientWidth: width, clientHeight: height } = map.getCanvas();
  const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
  if (ctx.canvas.width !== Math.round(width * ratio) || ctx.canvas.height !== Math.round(height * ratio)) {
    ctx.canvas.width = Math.round(width * ratio);
    ctx.canvas.height = Math.round(height * ratio);
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const zoom = map.getZoom();
  const visible = (p: Point) => {
    const { x, y } = map.project(p);
    return x < -40 || x > width + 40 || y < -40 || y > height + 40 ? null : { x, y };
  };
  const size = Math.min(1.7, 2 ** (zoom - 16));
  const seconds = elapsed / 1000;
  const lamps = cityLighting(hour).lamps;
  ctx.lineCap = "round";
  function crowd(group: typeof people, opacity: number) {
    ctx.globalAlpha = opacity;
    for (const [i, person] of group.entries()) {
      const p = visible(walker(person, seconds));
      if (!p) continue;
      const color = person.color ?? (i % 3 === 0 ? "#ffe49b" : "#c3fff3");
      if (zoom < 15.5) {
        ctx.fillStyle = color;
        ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
        continue;
      }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(size, size);
      const stride = 1.4 * Math.sin(person.offset + seconds * person.speed * 5);
      ctx.strokeStyle = "#eaf9fc";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-stride, 0); ctx.lineTo(0, -3); ctx.lineTo(stride, 0); ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillRect(-1.5, -6, 3, 3.6);
      ctx.fillStyle = "#ffe0bd";
      ctx.beginPath(); ctx.arc(0, -7.6, 1.4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }
  if (previous && mix < 1) crowd(previous, 1 - mix);
  crowd(people, mix);
  ctx.globalAlpha = 1;
  for (const car of vehicles(runs, serviceSeconds)) {
    const p = visible(car.position);
    if (!p) continue;
    const a = map.project(car.back), b = map.project(car.front);
    const length = Math.min(60, Math.max(15, Math.hypot(b.x - a.x, b.y - a.y)));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
    ctx.scale(length / 24, length / 24);
    ctx.fillStyle = "#0d202a";
    ctx.fillRect(-13, -5, 26, 10);
    ctx.fillStyle = paint[(Number(car.id[3]) - 1) % paint.length];
    ctx.fillRect(-12, -4, 24, 8);
    ctx.fillStyle = "#f3f9fd";
    ctx.fillRect(-10, -2, 18, 4);
    ctx.fillStyle = "#183442";
    for (let x = -9; x < 9; x += 4) ctx.fillRect(x, 1, 3, 2);
    ctx.fillRect(8, -3, 2, 6);
    if (lamps) {
      const beam = ctx.createLinearGradient(11, 0, 26, 0);
      beam.addColorStop(0, "#fff4a9ab");
      beam.addColorStop(1, "#fff4a900");
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(11, -3); ctx.lineTo(26, -7); ctx.lineTo(26, 7); ctx.lineTo(11, 3); ctx.fill();
    }
    ctx.fillStyle = lamps ? "#fffacb" : "#d2e4e7";
    ctx.fillRect(11, -3, 2, 2); ctx.fillRect(11, 1, 2, 2);
    ctx.restore();
  }
}
