type P = { x: number; y: number };
export function matchColor(from: Uint8ClampedArray, to: Uint8ClampedArray): { shadows: P; shadowsLevel: number; mids: P; midsLevel: number; highlights: P; highlightsLevel: number; saturation: number };
export function measure(rgba: Uint8ClampedArray): { points: number[][]; chroma: number; skin: number[] | null };
