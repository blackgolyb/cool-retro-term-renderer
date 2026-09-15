/**
 * cool-retro-term-webgl
 *
 * A WebGL-based CRT terminal renderer for XTerm.js
 *
 * This library provides authentic CRT visual effects including:
 * - Screen curvature
 * - RGB shift (chromatic aberration)
 * - Bloom
 * - Flickering
 * - Horizontal sync distortion
 * - Static noise
 * - Burn-in (phosphor persistence)
 * - Scanlines (rasterization)
 * - And more...
 *
 * @example
 * ```typescript
 * import { CRTTerminal } from 'cool-retro-term-webgl';
 * import { Terminal } from '@xterm/xterm';
 *
 * const container = document.getElementById('terminal');
 * const crt = new CRTTerminal({ container });
 *
 * const xterm = new Terminal();
 * xterm.open(document.createElement('div')); // Hidden container
 * crt.attachXTerm(xterm);
 *
 * xterm.write('Hello, World!');
 * ```
 *
 * @packageDocumentation
 */

export { CRTTerminal } from "./CRTTerminal";
export { TerminalText } from "./TerminalText";
export type { TerminalCell } from "./TerminalText";
export { TerminalFrame } from "./TerminalFrame";
export { XTermConnector } from "./XTermConnector";
export { CRTRendererAddon } from "./renderer/CRTRendererAddon";
export { CRTCanvasRenderer } from "./renderer/CRTCanvasRenderer";
export type {
	CRTRenderLayout,
	CRTRenderDimensions,
	CRTGridTarget,
	CRTIRequestRedrawEvent,
	IRendererLike,
} from "./renderer/types";
export type {
	CRTHoverRange,
	CRTMouseEvent,
	CRTMouseEventType,
	CRTTerminalSettings,
} from "./types";
export { DEFAULT_SETTINGS } from "./types";
