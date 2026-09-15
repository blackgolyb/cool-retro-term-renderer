/**
 * CRTCanvasRenderer - IRenderer implementation that draws xterm rows into a
 * backing canvas consumed by the existing Three.js CRT post-pass.
 *
 * This is the "real renderer" path: instead of the connector polling the whole
 * buffer on every write, xterm's RenderService calls `renderRows(start, end)`
 * with debounced dirty-row ranges, and only those rows are repainted. The
 * rest of the CRT pipeline (curvature, bloom, noise, ...) is untouched.
 *
 * It also implements CRTGridTarget so the app's existing mouse/touch selection
 * projection keeps working identically.
 */

import type { IBufferCell, Terminal } from "@xterm/xterm";
import { extractCell } from "../cellUtils";
import type {
	CRTRenderDimensions,
	CRTRenderLayout,
	CRTGridTarget,
	CRTIRequestRedrawEvent,
	IRendererLike,
} from "./types";

/**
 * Font configuration matching TerminalText (Fonts.qml TERMINUS_SCALED).
 */
const FONT_CONFIG = {
	family: "Terminus",
	fallback: "monospace",
	pixelSize: 12,
	lineSpacing: 1,
};

export interface CRTCanvasRendererOptions {
	terminal: Terminal;
	getLayout: () => CRTRenderLayout;
	getBackground: () => string;
	getForeground: () => string;
	onUpdated: () => void;
}

type SelectionPoint = { col: number; row: number };

export class CRTCanvasRenderer implements IRendererLike, CRTGridTarget {
	public readonly dimensions: CRTRenderDimensions;
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;

	private readonly terminal: Terminal;
	private readonly getLayout: () => CRTRenderLayout;
	private readonly getBackground: () => string;
	private readonly getForeground: () => string;
	private readonly onUpdated: () => void;

	// Reused per-line cell buffer to avoid allocation per cell
	private cellBuffer!: IBufferCell;

	// Selection state (absolute buffer coordinates)
	private selectionStart: SelectionPoint | null = null;
	private selectionEnd: SelectionPoint | null = null;
	private hoverRange: {
		row: number;
		startCol: number;
		endCol: number;
		viewportY: number;
	} | null = null;

	private cursorVisible = true;

	private redrawListeners = new Set<(e: CRTIRequestRedrawEvent) => void>();

	constructor(options: CRTCanvasRendererOptions) {
		this.terminal = options.terminal;
		this.getLayout = options.getLayout;
		this.getBackground = options.getBackground;
		this.getForeground = options.getForeground;
		this.onUpdated = options.onUpdated;

		this.canvas = document.createElement("canvas");
		const ctx = this.canvas.getContext("2d", { alpha: false });
		if (!ctx) {
			throw new Error("Could not get 2D context for CRT renderer addon");
		}
		this.ctx = ctx;

		this.dimensions = this.buildDimensions();
		this.cellBuffer = this.terminal.buffer.active.getNullCell();
		this.syncLayout();
	}

	public get onRequestRedraw(): (
		listener: (e: CRTIRequestRedrawEvent) => void,
	) => { dispose(): void } {
		return (listener) => {
			this.redrawListeners.add(listener);
			return {
				dispose: () => {
					this.redrawListeners.delete(listener);
				},
			};
		};
	}

	public getCanvas(): HTMLCanvasElement {
		return this.canvas;
	}

	// ===== Sizing =====

	private buildDimensions(): CRTRenderDimensions {
		const layout = this.getLayout();
		return this.computeDimensions(layout);
	}

	private computeDimensions(layout: CRTRenderLayout): CRTRenderDimensions {
		const dpr = layout.devicePixelRatio;
		const cellWidth = layout.charWidth * layout.screenScaling;
		const cellHeight = layout.charHeight * layout.screenScaling;
		return {
			css: {
				canvas: { width: layout.logicalWidth, height: layout.logicalHeight },
				cell: { width: cellWidth, height: cellHeight },
			},
			device: {
				canvas: {
					width: Math.round(layout.logicalWidth * dpr),
					height: Math.round(layout.logicalHeight * dpr),
				},
				cell: {
					width: Math.round(cellWidth * dpr),
					height: Math.round(cellHeight * dpr),
				},
				char: {
					width: Math.round(layout.charWidth * dpr),
					height: Math.round(layout.charHeight * dpr),
					left: 0,
					top: 0,
				},
			},
		};
	}

	private syncLayout(): void {
		const layout = this.getLayout();
		const dims = this.computeDimensions(layout);
		this.dimensions.css.canvas.width = dims.css.canvas.width;
		this.dimensions.css.canvas.height = dims.css.canvas.height;
		this.dimensions.css.cell.width = dims.css.cell.width;
		this.dimensions.css.cell.height = dims.css.cell.height;
		this.dimensions.device.canvas.width = dims.device.canvas.width;
		this.dimensions.device.canvas.height = dims.device.canvas.height;
		this.dimensions.device.cell.width = dims.device.cell.width;
		this.dimensions.device.cell.height = dims.device.cell.height;
		this.dimensions.device.char.width = dims.device.char.width;
		this.dimensions.device.char.height = dims.device.char.height;

		this.canvas.width = dims.device.canvas.width;
		this.canvas.height = dims.device.canvas.height;
		this.ctx.setTransform(
			layout.devicePixelRatio,
			0,
			0,
			layout.devicePixelRatio,
			0,
			0,
		);
	}

	public handleDevicePixelRatioChange(): void {
		this.syncLayout();
		this.renderRows(0, this.getLayout().rows - 1);
	}

	public handleResize(cols: number, rows: number): void {
		this.syncLayout();
		this.renderRows(0, cols > 0 && rows > 0 ? rows - 1 : 0);
	}

	public handleCharSizeChanged(): void {
		this.syncLayout();
		this.renderRows(0, this.getLayout().rows - 1);
	}

	// ===== Drawing helpers =====

	private get cellWidth(): number {
		const layout = this.getLayout();
		return layout.charWidth * layout.screenScaling;
	}

	private get cellHeight(): number {
		const layout = this.getLayout();
		return layout.charHeight * layout.screenScaling;
	}

	private get marginPixels(): number {
		return this.getLayout().totalMargin;
	}

	private get defaultBg(): string {
		return this.getBackground();
	}

	private get defaultFg(): string {
		return this.getForeground();
	}

	private buildFontStyle(
		cell: { bold: boolean; italic: boolean },
		fontSize: number,
		fontFamily: string,
	): string {
		const bold = cell.bold ? "bold " : "";
		const italic = cell.italic ? "italic " : "";
		return `${italic}${bold}${fontSize}px ${fontFamily}`;
	}

	private isCellSelected(col: number, row: number): boolean {
		if (!this.selectionStart || !this.selectionEnd) {
			return false;
		}

		const absRow = row + this.terminal.buffer.active.viewportY;

		let startRow = this.selectionStart.row;
		let startCol = this.selectionStart.col;
		let endRow = this.selectionEnd.row;
		let endCol = this.selectionEnd.col;

		if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
			[startRow, endRow] = [endRow, startRow];
			[startCol, endCol] = [endCol, startCol];
		}

		if (absRow < startRow || absRow > endRow) {
			return false;
		}

		if (absRow === startRow && absRow === endRow) {
			return col >= startCol && col <= endCol;
		}

		if (absRow === startRow) {
			return col >= startCol;
		}

		if (absRow === endRow) {
			return col <= endCol;
		}

		return true;
	}

	private isCellHovered(col: number, row: number): boolean {
		if (!this.hoverRange) return false;

		const absRow = row + this.hoverRange.viewportY;
		return (
			absRow === this.hoverRange.row &&
			col >= this.hoverRange.startCol &&
			col <= this.hoverRange.endCol
		);
	}

	private getCursorViewportRow(): { row: number; col: number } | null {
		const buffer = this.terminal.buffer.active;
		const cursorAbsLine = buffer.baseY + buffer.cursorY;
		const viewportStart = buffer.viewportY;
		const row = cursorAbsLine - viewportStart;
		const rows = this.getLayout().rows;
		if (row < 0 || row >= rows) {
			return null;
		}
		return {
			row,
			col: Math.min(buffer.cursorX, this.getLayout().cols - 1),
		};
	}

	// ===== Row painting =====

	private paintRow(row: number): void {
		const { ctx } = this;
		const buffer = this.terminal.buffer.active;
		const layout = this.getLayout();
		const rows = layout.rows;
		const cols = layout.cols;
		if (row < 0 || row >= rows) return;

		const fontSize = FONT_CONFIG.pixelSize * Math.max(layout.fontScale, 0.1);
		const fontFamily = layout.fontLoaded
			? `"${FONT_CONFIG.family}", ${FONT_CONFIG.fallback}`
			: FONT_CONFIG.fallback;

		const cellWidth = this.cellWidth;
		const cellHeight = this.cellHeight;
		const marginPixels = this.marginPixels;

		const lineIndex = row + buffer.viewportY;
		const line = buffer.getLine(lineIndex);

		const y = marginPixels + row * cellHeight;

		// Clear the full row with the default background
		ctx.fillStyle = this.defaultBg;
		ctx.fillRect(0, y, layout.logicalWidth, cellHeight);

		ctx.textBaseline = "top";
		ctx.imageSmoothingEnabled = false;

		const cursor = this.getCursorViewportRow();

		for (let col = 0; col < cols; col++) {
			this.cellBuffer = line?.getCell(col, this.cellBuffer) as IBufferCell;
			const cell = extractCell(this.cellBuffer);

			const isSelected = this.isCellSelected(col, row);
			const isHovered = this.isCellHovered(col, row);
			const isCursor =
				this.cursorVisible && cursor !== null && row === cursor.row && col === cursor.col;
			const x = marginPixels + col * cellWidth;

			// Skip continuation cells of wide characters
			if (cell.width === 0 && cell.char === "") {
				continue;
			}

			let fgColor: string;
			let bgColor: string | null;

			fgColor = cell.fg || this.defaultFg;
			bgColor = cell.bg;

			// Handle inverse (reverse video)
			if (cell.inverse) {
				const tmp = fgColor;
				fgColor = bgColor || this.defaultBg;
				bgColor = tmp;
			}

			if (isSelected || isCursor) {
				// Selection/cursor: white background, inverted text
				ctx.fillStyle = "#ffffff";
				ctx.fillRect(x, y, cellWidth, cellHeight);

				if (cell.char && cell.char !== " ") {
					ctx.fillStyle = bgColor || this.defaultBg;
					if (cell.dim) ctx.globalAlpha = 0.5;
					ctx.font = this.buildFontStyle(cell, fontSize, fontFamily);
					ctx.save();
					ctx.translate(x, y);
					ctx.scale(layout.screenScaling, layout.screenScaling);
					ctx.fillText(cell.char, 0, 0);
					ctx.restore();
					if (cell.dim) ctx.globalAlpha = 1.0;
				}
			} else {
				// Draw cell background if non-default
				if (bgColor && !isCursor) {
					ctx.fillStyle = bgColor;
					ctx.fillRect(x, y, cellWidth, cellHeight);
				}

				// Draw character
				if (cell.char && cell.char !== " ") {
					if (cell.dim) ctx.globalAlpha = 0.5;
					ctx.fillStyle = fgColor;
					ctx.font = this.buildFontStyle(cell, fontSize, fontFamily);
					ctx.save();
					ctx.translate(x, y);
					ctx.scale(layout.screenScaling, layout.screenScaling);
					ctx.fillText(cell.char, 0, 0);
					ctx.restore();
					if (cell.dim) ctx.globalAlpha = 1.0;
				}

				// Underline (attribute or hover range)
				if ((cell.underline || isHovered) && !isCursor) {
					ctx.fillStyle = fgColor;
					const underlineY = y + cellHeight - 1 * layout.screenScaling;
					ctx.fillRect(x, underlineY, cellWidth, 1 * layout.screenScaling);
				}

				// Strikethrough
				if (cell.strikethrough && !isCursor) {
					ctx.fillStyle = fgColor;
					const strikeY = y + cellHeight * 0.5;
					ctx.fillRect(x, strikeY, cellWidth, 1 * layout.screenScaling);
				}
			}
		}
	}

	// ===== IRenderer interface =====

	public renderRows(start: number, end: number): void {
		const layout = this.getLayout();
		const rows = layout.rows;
		const clampedStart = Math.max(0, Math.min(start, rows - 1));
		const clampedEnd = Math.max(clampedStart, Math.min(end, rows - 1));

		// On a full repaint, fill the entire canvas (including top/bottom
		// margins outside the row area) with the background color first.
		// Individual row paints only cover their row band, so the margins
		// would stay black without this.
		if (clampedStart === 0 && clampedEnd === rows - 1) {
			this.ctx.fillStyle = this.defaultBg;
			this.ctx.fillRect(
				0,
				0,
				layout.logicalWidth,
				layout.logicalHeight,
			);
		}

		for (let row = clampedStart; row <= clampedEnd; row++) {
			this.paintRow(row);
		}
		this.onUpdated();
	}

	public handleSelectionChanged(
		start: [number, number] | undefined,
		end: [number, number] | undefined,
		_columnSelectMode: boolean,
	): void {
		if (!start || !end) {
			this.selectionStart = null;
			this.selectionEnd = null;
		} else {
			this.selectionStart = { col: start[0], row: start[1] };
			this.selectionEnd = { col: end[0], row: end[1] };
		}
		this.renderRows(0, this.getLayout().rows - 1);
	}

	public handleCursorMove(): void {
		const cursor = this.getCursorViewportRow();
		if (cursor) {
			this.renderRows(cursor.row, cursor.row);
		}
	}

	public handleBlur(): void {
		// Cursor drawing is driven by renderRows; nothing terminal-specific here.
	}

	public handleFocus(): void {
		const cursor = this.getCursorViewportRow();
		if (cursor) {
			this.renderRows(cursor.row, cursor.row);
		}
	}

	public clear(): void {
		const layout = this.getLayout();
		this.ctx.fillStyle = this.defaultBg;
		this.ctx.fillRect(0, 0, layout.logicalWidth, layout.logicalHeight);
		this.onUpdated();
	}

	public clearTextureAtlas(): void {
		this.clear();
	}

	// ===== CRTGridTarget =====

	setSelection(
		start: SelectionPoint | null,
		end: SelectionPoint | null,
		_viewportY?: number,
	): void {
		this.selectionStart = start;
		this.selectionEnd = end;
		this.renderRows(0, this.getLayout().rows - 1);
	}

	clearSelection(): void {
		this.selectionStart = null;
		this.selectionEnd = null;
		this.renderRows(0, this.getLayout().rows - 1);
	}

	updateSelectionViewport(_viewportY: number): void {
		// viewportY is read from the buffer at paint time
	}

	getSelection(): {
		start: SelectionPoint | null;
		end: SelectionPoint | null;
	} {
		return { start: this.selectionStart, end: this.selectionEnd };
	}

	setCursorPosition(_col: number, _row: number): void {
		const cursor = this.getCursorViewportRow();
		if (cursor) {
			this.renderRows(cursor.row, cursor.row);
		}
	}

	setCursorVisible(visible: boolean): void {
		this.cursorVisible = visible;
	}

	setHoverRange(
		range: {
			row: number;
			startCol: number;
			endCol: number;
			viewportY: number;
		} | null,
	): void {
		this.hoverRange = range;
		this.renderRows(0, this.getLayout().rows - 1);
	}

	render(): void {
		this.onUpdated();
	}

	/**
	 * Repaint the whole grid using the current layout (e.g. after colors
	 * change via applySettings).
	 */
	refreshAll(): void {
		this.renderRows(0, this.getLayout().rows - 1);
	}

	// ===== IDisposable =====

	public dispose(): void {
		this.redrawListeners.clear();
		this.canvas.width = 0;
		this.canvas.height = 0;
	}
}