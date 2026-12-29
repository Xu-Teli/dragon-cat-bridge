// All coordinates are CSS pixels in the MCP App viewport. The host can
// position its floating composer over one column without covering the others.
export function roomClearance(box, rects, safeBottom = 0, allowEdge = false) {
  const width = box.right - box.left;
  const base = { bottom: safeBottom, left: 0, right: 0 };
  if (!(width > 0 && box.bottom > box.top) || !Array.isArray(rects)) return base;

  const gap = 8;
  const controls = 235;
  const limit = Math.floor((box.bottom - box.top) * 0.44);
  for (const rect of rects) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    const { x, y, width: w, height: h } = rect;
    if (
      w <= 0 ||
      h <= 0 ||
      x >= box.right ||
      x + w <= box.left ||
      y >= box.bottom - safeBottom ||
      y + h <= box.top ||
      y + h <= box.bottom - limit
    )
      continue;

    // For a compact control at the edge of a narrow chat, clear only that
    // corner. Do not reduce the remaining line below the action row's width.
    const left = Math.ceil(x + w - box.left + gap);
    const right = Math.ceil(box.right - x + gap);
    if (allowEdge && w <= 96 && h <= 96 && Math.min(left, right) <= 100) {
      const edge = left < right ? 'left' : 'right';
      const other = left < right ? 'right' : 'left';
      const inset = Math.min(left, right);
      if (width - inset - Math.max(25, base[other]) >= controls) {
        base[edge] = Math.max(base[edge], inset);
        continue;
      }
    }
    // The whole column stays painted. Only its bottom controls move.
    base.bottom = Math.max(base.bottom, Math.min(limit, Math.ceil(box.bottom - y)));
  }
  return base;
}
