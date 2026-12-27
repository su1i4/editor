/** Движение, которое повторяет найденные точки (MK-06). Всё в точках кадра. */

/** Куда попадёт точка p, если первая пара ушла из a0, b0 в a, b. Одна точка даёт только сдвиг. */
export function follow(from, to, p) {
  const [a0, b0] = from;
  const [a, b] = to;
  const [dx, dy] = [p.x - a0.x, p.y - a0.y];
  if (!b0 || !b) return { x: p.x + a.x - a0.x, y: p.y + a.y - a0.y, zoom: 1, turn: 0 };
  const [u, v] = [{ x: b0.x - a0.x, y: b0.y - a0.y }, { x: b.x - a.x, y: b.y - a.y }];
  const zoom = Math.hypot(v.x, v.y) / (Math.hypot(u.x, u.y) || 1);
  const turn = Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y);
  const [c, s] = [Math.cos(turn) * zoom, Math.sin(turn) * zoom];
  return { x: a.x + c * dx - s * dy, y: a.y + s * dx + c * dy, zoom, turn: (turn * 180) / Math.PI };
}

/** Угол не прыгает на 360: каждый следующий ближе к прошлому. */
export function unwrap(all) {
  let add = 0;
  return all.map((v, i) => {
    if (i) { const d = v - all[i - 1]; if (d > 180) add -= 360; else if (d < -180) add += 360; }
    return v + add;
  });
}

/** Четыре точки по часовой от левой верхней, в каком бы порядке их ни ставили. */
export function clockwise(spots) {
  const c = { x: spots.reduce((s, p) => s + p.x, 0) / spots.length, y: spots.reduce((s, p) => s + p.y, 0) / spots.length };
  const round = [...spots].sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
  const first = round.reduce((k, p, i) => (p.x + p.y < round[k].x + round[k].y ? i : k), 0);
  return [...round.slice(first), ...round.slice(0, first)];
}
