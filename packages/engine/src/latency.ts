/**
 * Устойчивая задержка до колонок. Chrome сообщает её с дрожью: 8, 16, снова 8 мс, а изредка с одиночным выбросом.
 * Звук при этом идёт ровно, поэтому верить каждому значению нельзя: за ним дёрнется картинка.
 * Берём середину последних значений. Настоящая смена, например наушники Bluetooth, держится и быстро перевешивает.
 */
export class SteadyLatency {
  private static readonly KEEP = 24;
  private readonly seen: number[] = [];
  private last = -Infinity;
  private steady = 0;

  /** seconds: что сообщил браузер. now: время в мс, чаще раза в 50 мс значения не берём. */
  push(seconds: number, now: number): number {
    if (!(seconds > 0) || now - this.last < 50) return this.steady || Math.max(0, seconds) || 0;
    this.last = now;
    this.seen.push(seconds);
    if (this.seen.length > SteadyLatency.KEEP) this.seen.shift();
    const s = [...this.seen].sort((a, b) => a - b);
    // Крайние четверти отбрасываем, остальное усредняем: иначе при ровной дрожи середина прыгала бы сама.
    const cut = Math.floor(s.length / 4);
    const mid = s.slice(cut, s.length - cut);
    return (this.steady = mid.reduce((a, b) => a + b, 0) / mid.length);
  }
}
