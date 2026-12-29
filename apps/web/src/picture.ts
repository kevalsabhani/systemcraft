// The canvas as a picture: for the PNG download and for the report.
import { HEALTH_STYLE } from "./format";

export function dataUrlToBlob(url: string): Blob {
  const [head, data] = url.split(",", 2);
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? "application/octet-stream";
  const bin = atob(data ?? "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

const PICTURE_STYLES = ["align-items", "background-color", "border", "border-radius", "bottom", "box-shadow", "box-sizing", "color", "display", "fill", "flex", "flex-direction", "flex-shrink", "font-family", "font-size", "font-weight", "font-variant-numeric", "gap", "height", "inset", "justify-content",
  "left", "letter-spacing", "line-height", "margin", "max-width", "min-height", "min-width", "opacity", "overflow", "overflow-wrap", "padding", "position", "right", "stroke", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "stroke-width", "text-align", "text-overflow", "top", "transform", "transform-origin", "visibility", "white-space", "width", "z-index",
  "-webkit-line-clamp", "-webkit-box-orient", "marker-end"];

/** PNG of the canvas (minimap, controls and panels left out). */
export async function captureCanvasPng(): Promise<string> {
  const el = document.querySelector<HTMLElement>("#sc-canvas .react-flow__viewport");
  if (!el) throw new Error("the canvas is not on screen");
  // the whole design, not the part in view: every card is in the page, so the picture is drawn around all of them
  const cards = [...el.querySelectorAll<HTMLElement>(".react-flow__node")].map((n) => {
    const t = new DOMMatrixReadOnly(getComputedStyle(n).transform);
    return { x: t.m41, y: t.m42, r: t.m41 + n.offsetWidth, b: t.m42 + n.offsetHeight };
  });
  if (!cards.length) throw new Error("the design is empty");
  const PADDING = 48;
  const x = Math.min(...cards.map((c) => c.x)) - PADDING, y = Math.min(...cards.map((c) => c.y)) - PADDING;
  const width = Math.ceil(Math.max(...cards.map((c) => c.r)) + PADDING - x), height = Math.ceil(Math.max(...cards.map((c) => c.b)) + PADDING - y);
  // loaded on first use: most visits never export a PNG
  const { toPng } = await import("html-to-image");
  // the picture is drawn at full size, where the labels for a zoomed-out canvas are not needed
  const canvas = document.getElementById("sc-canvas"), far = canvas?.hasAttribute("data-far");
  canvas?.removeAttribute("data-far");
  return toPng(el, {
    backgroundColor: "#ffffff",
    width, height,
    style: { width: `${width}px`, height: `${height}px`, transform: `translate(${-x}px, ${-y}px) scale(1)` },
    pixelRatio: Math.min(2, 8000 / Math.max(width, height)), // browsers refuse much larger pictures
    // copying every style of every element froze the page for seconds on a large design: these are the ones the cards use
    includeStyleProperties: PICTURE_STYLES,
    filter: (node) => !(node instanceof HTMLElement && (node.classList.contains("react-flow__minimap") || node.classList.contains("react-flow__controls") || node.classList.contains("react-flow__panel"))),
  }).finally(() => { if (far) canvas?.setAttribute("data-far", ""); });
}

/** The picture on its own explains itself: the design's name, what it costs and how it does, and what the colours mean. */
export async function withCaption(png: string, title: string, line: string): Promise<string> {
  const bytes = Uint8Array.from(atob(png.slice(png.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" })), size = Math.max(22, Math.round(picture.width / 70)), top = size * 4;
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d");
  if (!g) return png;
  canvas.width = picture.width; canvas.height = picture.height + top + size * 3;
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, canvas.width, canvas.height);
  const font = (px: number, weight = 400) => { g.font = `${weight} ${px}px system-ui, sans-serif`; };
  g.fillStyle = "#0f172a"; font(size * 1.3, 600); g.fillText(title, size, size * 1.9, canvas.width - 2 * size);
  g.fillStyle = "#475569"; font(size); g.fillText(line, size, size * 3.4, canvas.width - 2 * size);
  g.drawImage(picture, 0, top);
  font(size * 0.85);
  let x = size; const y = canvas.height - size;
  for (const [colour, word] of [[HEALTH_STYLE.healthy.hex, "Healthy"], [HEALTH_STYLE.warning.hex, HEALTH_STYLE.warning.label], [HEALTH_STYLE.critical.hex, HEALTH_STYLE.critical.label], ["#7c3aed", "Slowest route"]] as const) {
    g.fillStyle = colour; g.beginPath(); g.arc(x + size * 0.3, y - size * 0.3, size * 0.3, 0, 7); g.fill();
    g.fillStyle = "#475569"; g.fillText(word, x + size * 0.9, y); x += size * 2.2 + g.measureText(word).width;
  }
  return canvas.toDataURL("image/png");
}

/** The picture once the canvas has drawn every component: the report can be the first page that opens. */
export async function captureWhenDrawn(components: number): Promise<string> {
  const drawn = () => document.querySelectorAll("#sc-canvas .react-flow__node").length >= components;
  if (!drawn()) {
    for (let i = 0; i < 50 && !drawn(); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300)); // the connections follow once the components have been measured
  }
  return captureCanvasPng();
}
