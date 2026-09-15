/**
 * Renderer addon types.
 *
 * xterm.js does not publicly export its internal renderer contract
 * (`IRenderer`, `IRenderDimensions`, ...). These are structural copies of the
 * shapes defined in `browser/renderer/shared/Types.d.ts` so that a custom
 * renderer addon can register itself via the internal RenderService without
 * depending on xterm internals.
 */

/**
 * Layout data produced by TerminalText describing how the CRT grid maps onto
 * the canvas. Used by the renderer addon to keep its backing canvas in sync.
 */
export interface CRTRenderLayout {
	cols: number;
	rows: number;
	logicalWidth: number;
	logicalHeight: number;
	devicePixelRatio: number;
	screenScaling: number;
	totalMargin: number;
	charWidth: number;
	charHeight: number;
	fontScale: number;
	fontLoaded: boolean;
}

export interface CRTSize {
	width: number;
	height: number;
}

export interface CRTRenderDimensions {
	css: {
		canvas: CRTSize;
		cell: CRTSize;
	};
	device: {
		canvas: CRTSize;
		cell: CRTSize;
		char: CRTSize & { left: number; top: number };
	};
}

export interface CRTIRequestRedrawEvent {
	start: number;
	end: number;
	sync?: boolean;
}

/**
 * Structural copy of xterm's internal `IRenderer`.
 */
export interface IRendererLike {
	readonly dimensions: CRTRenderDimensions;
	onRequestRedraw(
		listener: (e: CRTIRequestRedrawEvent) => void,
	): { dispose(): void };
	dispose(): void;
	handleDevicePixelRatioChange(): void;
	handleResize(cols: number, rows: number): void;
	handleCharSizeChanged(): void;
	handleBlur(): void;
	handleFocus(): void;
	handleSelectionChanged(
		start: [number, number] | undefined,
		end: [number, number] | undefined,
		columnSelectMode: boolean,
	): void;
	handleCursorMove(): void;
	clear(): void;
	renderRows(start: number, end: number): void;
	clearTextureAtlas?(): void;
}

/**
 * A grid surface that selection/cursor state can be drawn to. Both
 * TerminalText and CRTCanvasRenderer implement this so the app's mouse
 * selection projection keeps working regardless of rendering mode.
 */
export interface CRTGridTarget {
	setSelection(
		start: { col: number; row: number } | null,
		end: { col: number; row: number } | null,
		viewportY?: number,
	): void;
	updateSelectionViewport(viewportY: number): void;
	clearSelection(): void;
	getSelection(): {
		start: { col: number; row: number } | null;
		end: { col: number; row: number } | null;
	};
	setCursorPosition(col: number, row: number): void;
	setCursorVisible(visible: boolean): void;
	setHoverRange(
		range: { row: number; startCol: number; endCol: number; viewportY: number } | null,
	): void;
}
