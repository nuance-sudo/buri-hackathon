import { drawPedestrian, drawTram, miniatureView } from "./miniatures.js";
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
  const size = Math.min(2.1, 2 ** (zoom - 15.8));
  const pitch = map.getPitch();
  const view = miniatureView(pitch);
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
      const ahead = map.project(walker(person, seconds + .12));
      const behind = map.project(walker(person, Math.max(0, seconds - .12)));
      drawPedestrian(ctx, view(ahead.x - behind.x, ahead.y - behind.y), color,
        person.offset + seconds * person.speed * 5, i);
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
    // The model projection applies pitch, so measure its scale on the ground plane.
    const groundLength = Math.hypot(b.x - a.x, (b.y - a.y) / Math.cos(pitch * Math.PI / 180));
    const length = Math.min(64, Math.max(18, groundLength));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(length / 24, length / 24);
    drawTram(ctx, view(b.x - a.x, b.y - a.y),
      paint[(Number(car.id[3]) - 1) % paint.length] ?? paint[0], lamps);
    ctx.restore();
  }
}
