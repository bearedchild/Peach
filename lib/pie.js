import { fmtCad } from './money.js';

// Pure SVG pie charts (no external libraries). Amounts and percentages are drawn inside the pie;
// small slices get a label just outside with a leader line. Names appear in the legend under the chart.
const W = 480, H = 300, CX = 240, CY = 150, R = 100;
export const PALETTE = ['#ffb38a', '#8ecbff', '#8fd6a4', '#c3b1ff', '#f5d27a', '#7fd9d0', '#ff8f8f', '#e6a7d8', '#b8c4cf'];
const INK_DARK = '#1c1c1e', INK_LIGHT = '#f4eeea', EDGE = '#28282b';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n2 = (x) => x.toFixed(2);
export const fmtPct = (v) => `${Math.round(v * 10) / 10}%`;

/** Slices: [{ name, cents, fill?, ink?, pctText? }]. Zero/negative slices are dropped. */
export function pieGeometry(slices) {
  const used = slices.filter((s) => s.cents > 0);
  const total = used.reduce((a, s) => a + s.cents, 0);
  let deg = 0;
  const arcs = used.map((s, i) => {
    const pct = (s.cents / total) * 100;
    const start = deg;
    deg += pct * 3.6;
    return { ...s, i, pct, start, end: deg, mid: (start + deg) / 2,
      fill: s.fill ?? PALETTE[i % PALETTE.length], ink: s.ink ?? INK_DARK, pctShown: s.pctText ?? fmtPct(pct) };
  });
  return { total, arcs };
}

export function pieSvg(slices, { label = 'Pie chart' } = {}) {
  const { total, arcs } = pieGeometry(slices);
  if (!total) return '';
  const pt = (d, r) => { const a = ((d - 90) * Math.PI) / 180; return [CX + r * Math.cos(a), CY + r * Math.sin(a)]; };
  let shapes = '', inside = '';
  const outs = [];

  for (const a of arcs) {
    if (arcs.length === 1) {
      shapes += `<circle cx="${CX}" cy="${CY}" r="${R}" fill="${a.fill}" stroke="${EDGE}" stroke-width="2"/>`;
    } else {
      const [x0, y0] = pt(a.start, R), [x1, y1] = pt(a.end, R);
      shapes += `<path d="M${CX} ${CY} L${n2(x0)} ${n2(y0)} A${R} ${R} 0 ${a.end - a.start > 180 ? 1 : 0} 1 ${n2(x1)} ${n2(y1)} Z" fill="${a.fill}" stroke="${EDGE}" stroke-width="2"/>`;
    }
    if (arcs.length === 1 || a.pct >= 12) {
      const [tx, ty] = arcs.length === 1 ? [CX, CY] : pt(a.mid, R * 0.62);
      const lines = [];
      if (a.name && (arcs.length === 1 || a.pct >= 25)) lines.push({ t: a.name, size: 11, weight: 500 });
      lines.push({ t: fmtCad(a.cents), size: 15, weight: 700 }, { t: a.pctShown, size: 12, weight: 500 });
      const height = lines.reduce((s, l) => s + l.size + 3, 0);
      let y = ty - height / 2;
      inside += `<text text-anchor="middle" fill="${a.ink}">${lines.map((l) => { y += l.size + 3; return `<tspan x="${n2(tx)}" y="${n2(y - 3)}" font-size="${l.size}" font-weight="${l.weight}">${esc(l.t)}</tspan>`; }).join('')}</text>`;
    } else {
      const [, y] = pt(a.mid, R + 16);
      outs.push({ a, right: Math.sin(((a.mid) * Math.PI) / 180) >= 0, y });
    }
  }

  // outside labels: keep them apart vertically, one stack per side
  let outer = '';
  for (const right of [true, false]) {
    const side = outs.filter((o) => o.right === right).sort((p, q) => p.y - q.y);
    side.forEach((o, k) => { if (k > 0 && o.y < side[k - 1].y + 18) o.y = side[k - 1].y + 18; });
    for (let k = side.length - 1; k >= 0; k--) {
      const cap = k === side.length - 1 ? H - 10 : side[k + 1].y - 18;
      if (side[k].y > cap) side[k].y = cap;
    }
    for (const o of side) {
      const [px, py] = pt(o.a.mid, R), [qx, qy] = pt(o.a.mid, R + 10);
      const tx = right ? CX + R + 24 : CX - R - 24;
      outer += `<polyline points="${n2(px)},${n2(py)} ${n2(qx)},${n2(qy)} ${n2(tx - (right ? 4 : -4))},${n2(o.y - 4)}" fill="none" stroke="${o.a.fill}" stroke-width="1.5"/>`
        + `<text x="${n2(tx)}" y="${n2(o.y)}" text-anchor="${right ? 'start' : 'end'}" font-size="14" font-weight="600" fill="${INK_LIGHT}">${esc(fmtCad(o.a.cents))} · ${esc(o.a.pctShown)}</text>`;
    }
  }

  const desc = arcs.map((a) => `${a.name} ${fmtCad(a.cents)} ${a.pctShown}`).join(', ');
  return `<svg class="pie" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${label}: ${desc}`)}" xmlns="http://www.w3.org/2000/svg">${shapes}${outer}${inside}</svg>`;
}

/** Legend with the same colours as the pie: name, amount and percentage in plain text. */
export function pieLegend(slices) {
  const { arcs } = pieGeometry(slices);
  return `<ul class="legend">${arcs.map((a) => `<li><span class="sw" style="background:${a.fill}"></span><span class="lg-name">${esc(a.name)}</span>`
    + `<span class="lg-val">${esc(fmtCad(a.cents))} · ${esc(a.pctShown)}</span></li>`).join('')}</ul>`;
}
