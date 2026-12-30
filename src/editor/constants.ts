/**
 * 顶层块上承载脏块追踪 id 的属性名（序列化时不得输出）。
 *
 * 放在独立模块里，避免 src/editor/types.ts 与 src/editor/schema/extensions.ts
 * 之间产生运行时循环依赖。
 */
export const BLOCK_KEY_ATTR = 'blockKey';
