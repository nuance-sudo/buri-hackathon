import { formatCount } from "./display.mjs";

const status = document.querySelector("#status");
try {
  const response = await fetch("/__loop/fixture");
  if (!response.ok) throw new Error(`fixture HTTP ${response.status}`);
  const fixture = await response.json();
  for (const { name, count } of fixture.samples) {
    const item = document.createElement("li");
    item.textContent = `${name}: ${formatCount(count)}`;
    document.querySelector("ul").append(item);
  }
  status.textContent = `${fixture.label} · ${fixture.observedAt}`;
} catch (error) {
  status.textContent = "fixture を読み込めませんでした";
  console.error(error);
}
