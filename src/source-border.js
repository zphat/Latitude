// Data-only, relative to the shorter visible edge. Undecorated sources keep
// their original rendering path; decorations need no images, timers or decoder.
export const BORDER_STYLES = [
  ["off", "None"],
  ["solid", "Solid outline"],
  ["gradient", "Two-color gradient"],
  ["double", "Double line"],
  ["corners", "Corner brackets"],
  ["orbit", "Orbit ticks"],
];
export const DEFAULT_BORDER = Object.freeze({
  style: "off",
  color: "#d1ff4a",
  accent: "#69d9cc",
  width: 2,
});
const styles = new Set(BORDER_STYLES.map(([key]) => key));
const ink = (value, fallback) =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
export function borderSettings(value) {
  if (!value || typeof value !== "object" || !styles.has(value.style))
    return null;
  return {
    style: value.style,
    color: ink(value.color, DEFAULT_BORDER.color),
    accent: ink(value.accent, DEFAULT_BORDER.accent),
    width: Number.isFinite(value.width)
      ? Math.max(0.25, Math.min(8, value.width))
      : DEFAULT_BORDER.width,
  };
}
export function shapePath(p, x, y, w, h, shape, radius) {
  if (shape === "circle")
    p.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (shape === "rounded")
    p.roundRect(x, y, w, h, Math.min(Math.max(0, radius), w / 2, h / 2));
  else p.rect(x, y, w, h);
}
const cache = new WeakMap();
function strokes(w, h, shape, radius, style, band) {
  const ring = (inset, width, paint, dashed = false) => {
    const path = new Path2D();
    shapePath(
      path,
      inset,
      inset,
      w - 2 * inset,
      h - 2 * inset,
      shape,
      radius - inset,
    );
    return { path, width, paint, dashed };
  };
  if (style === "double")
    return [
      ring(band * 0.22, band * 0.44, "color"),
      ring(band * 0.84, band * 0.32, "accent"),
    ];
  if (style === "orbit")
    return [
      ring(band * 0.5, band * 0.32, "color"),
      ring(band * 0.5, band, "accent", true),
    ];
  if (style !== "corners")
    return [ring(band / 2, band, style === "gradient" ? "gradient" : "color")];
  const path = new Path2D(),
    inset = band / 2,
    cx = w / 2,
    cy = h / 2;
  if (shape === "circle") {
    for (let i = 0; i < 4; i++) {
      const a = ((i + 0.5) * Math.PI) / 2,
        sweep = Math.PI / 10;
      path.moveTo(
        cx + (cx - inset) * Math.cos(a - sweep),
        cy + (cy - inset) * Math.sin(a - sweep),
      );
      path.ellipse(cx, cy, cx - inset, cy - inset, 0, a - sweep, a + sweep);
    }
  } else {
    const r =
      shape === "rounded"
        ? Math.max(0, Math.min(radius, w / 2, h / 2) - inset)
        : 0;
    const arm = Math.min(
      (Math.min(w, h) - band) * 0.49,
      Math.max(r, Math.min(w, h) * 0.2),
    );
    for (const [x, y, dx, dy] of [
      [inset, inset, 1, 1],
      [w - inset, inset, -1, 1],
      [inset, h - inset, 1, -1],
      [w - inset, h - inset, -1, -1],
    ]) {
      path.moveTo(x + arm * dx, y);
      path.lineTo(x + r * dx, y);
      if (r) path.arcTo(x, y, x, y + r * dy, r);
      else path.lineTo(x, y);
      path.lineTo(x, y + arm * dy);
    }
  }
  return [{ path, width: band, paint: "color" }];
}
export function paintBorder(ctx, layer, x, y, w, h) {
  const b = layer.border;
  if (!b || b.style === "off" || w <= 0 || h <= 0) return;
  const short = Math.min(w, h),
    band = (short * b.width) / 100;
  let entry = cache.get(layer);
  if (
    !entry ||
    entry.w !== w ||
    entry.h !== h ||
    entry.shape !== layer.shape ||
    entry.radius !== layer.radius ||
    entry.style !== b.style ||
    entry.band !== band
  ) {
    entry = {
      w,
      h,
      shape: layer.shape,
      radius: layer.radius,
      style: b.style,
      band,
      lines: strokes(w, h, layer.shape, layer.radius, b.style, band),
    };
    cache.set(layer, entry);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  for (const line of entry.lines) {
    if (line.paint === "gradient") {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, b.color);
      g.addColorStop(1, b.accent);
      ctx.strokeStyle = g;
    } else ctx.strokeStyle = b[line.paint];
    if (line.dashed)
      ctx.setLineDash([Math.max(band, short * 0.034), short * 0.12]);
    ctx.lineWidth = line.width;
    ctx.stroke(line.path);
  }
  ctx.restore();
}
