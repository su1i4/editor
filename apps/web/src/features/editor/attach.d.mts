type P = { x: number; y: number };
export function follow(from: P[], to: P[], p: P): P & { zoom: number; turn: number };
export function unwrap(all: number[]): number[];
export function clockwise(spots: P[]): P[];
