/** Точка входа для серверного рендера: те же кадры и тот же микс, без воркеров. */
export * from './audio';
export * from './compile';
export * from './frames';
export * from './scene';
export * from './text';
export { soundFiles } from './export';
export type { SourceSpec, Luts } from './protocol';
export { Renderer } from './renderer';
