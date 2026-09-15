/**
 * XTermConnector - Minimal bridge between xterm.js and TerminalText renderer
 *
 * This connector provides a simple interface to sync XTerm.js buffer content,
 * cursor position, and selection to the CRT renderer. It does NOT handle
 * keyboard input, shell emulation, or any application-specific logic.
 *
 * Users are expected to handle their own XTerm input/output logic.
 *
 * Color extraction: syncBuffer() now reads per-cell foreground/background
 * colors and text attributes (bold, italic, underline, etc.) from the xterm
 * buffer using the IBufferCell API, and passes them to TerminalText via
 * setCells() so that the canvas renders actual terminal colors.
 */

import type { IBufferCell, Terminal } from "@xterm/xterm";
import type { TerminalCell, TerminalText } from "./TerminalText";
import type { CRTMouseEvent } from "./types";
import type { CRTGridTarget } from "./renderer/types";
import { cellColorToCSS } from "./cellUtils";

export class XTermConnector {
	private xterm: Terminal;
	private terminalText: TerminalText;
	// Store the active render target (defaults to the TerminalText renderer,
	// but in "addon" renderer mode this is the CRTCanvasRenderer instance).
	private renderTarget: CRTGridTarget;
	// When using the native renderer addon, the buffer content is painted by
	// the renderer, so the polling-based syncBuffer() is disabled.
	private syncBufferEnabled: boolean;
	private disposed = false;

	// Selection state
	private isSelecting = false;
	private selectionStart: { col: number; row: number } | null = null;

	// Reusable IBufferCell to avoid allocation per cell
	private cellBuffer: IBufferCell | undefined;
	private mouseEventHandlers = new Set<(event: CRTMouseEvent) => void>();

	constructor(
		xterm: Terminal,
		terminalText: TerminalText,
		options: { renderTarget?: CRTGridTarget; syncBuffer?: boolean } = {},
	) {
		this.xterm = xterm;
		this.terminalText = terminalText;
		this.renderTarget = options.renderTarget ?? terminalText;
		this.syncBufferEnabled = options.syncBuffer ?? true;

		// Initial sync
		this.syncBuffer();
		this.syncCursor();

		// Listen for scroll events to update the renderer
		this.xterm.onScroll(() => {
			if (!this.disposed) {
				this.syncBuffer();
				this.syncCursor();
			}
		});

		// Listen for cursor changes
		this.xterm.onCursorMove(() => {
			if (!this.disposed) {
				this.syncCursor();
			}
		});

		// Listen for data/writes to update display
		this.xterm.onWriteParsed(() => {
			if (!this.disposed) {
				this.syncBuffer();
				this.syncCursor();
			}
		});
	}

	/**
	 * Sync the XTerm buffer content to the TerminalText renderer.
	 * Extracts per-cell character, foreground color, background color,
	 * and text attributes (bold, italic, underline, etc.).
	 */
	syncBuffer(): void {
		if (!this.syncBufferEnabled) return;

		const buffer = this.xterm.buffer.active;
		const totalLines = buffer.length;
		const viewportStart = buffer.viewportY;
		const rows = this.xterm.rows;
		const cols = this.xterm.cols;

		// Update selection viewport offset
		this.renderTarget.updateSelectionViewport(viewportStart);

		const cellGrid: TerminalCell[][] = [];

		for (let i = 0; i < rows; i++) {
			const lineIndex = viewportStart + i;
			const cellRow: TerminalCell[] = [];

			if (lineIndex < totalLines) {
				const line = buffer.getLine(lineIndex);
				if (line) {
					for (let j = 0; j < cols; j++) {
						// Reuse buffer cell to reduce allocations
						this.cellBuffer = line.getCell(j, this.cellBuffer) ?? undefined;
						if (this.cellBuffer) {
							const cell = this.cellBuffer;
							const char = cell.getChars();
							const width = cell.getWidth();

							// Skip continuation cells of wide characters
							if (width === 0 && char === "") {
								cellRow.push({
									char: "",
									fg: null,
									bg: null,
								});
								continue;
							}

							const fg = cellColorToCSS(cell, true);
							const bg = cellColorToCSS(cell, false);

							// Extract text attributes from cell
							// xterm.js stores attributes in a bitmask:
							// Bit 0: bold
							// Bit 1: underline
							// Bit 2: blink
							// Bit 3: inverse
							// Bit 4: invisible
							// Bit 5: italic (some implementations)
							// Bit 6: dim
							// Bit 7: strikethrough (some implementations)
							//
							// However, the public API doesn't expose the raw bitmask.
							// We use isBold(), isItalic(), etc. if available,
							// or fall back to checking the attrs bitfield.
							const isBold = cell.isBold();
							const isDim = cell.isDim();
							const isItalic = cell.isItalic();
							const isUnderline = cell.isUnderline();
							const isInverse = cell.isInverse();
							const isStrikethrough = cell.isStrikethrough();

							cellRow.push({
								char: char,
								fg: fg,
								bg: bg,
								bold: isBold ? true : undefined,
								dim: isDim ? true : undefined,
								italic: isItalic ? true : undefined,
								underline: isUnderline ? true : undefined,
								inverse: isInverse ? true : undefined,
								strikethrough: isStrikethrough ? true : undefined,
							});
						} else {
							cellRow.push({
								char: "",
								fg: null,
								bg: null,
							});
						}
					}
				}
			}

			// Pad short rows
			while (cellRow.length < cols) {
				cellRow.push({ char: "", fg: null, bg: null });
			}

			cellGrid.push(cellRow);
		}

		this.terminalText.setCells(cellGrid);
	}

	/**
	 * Sync the cursor position to the TerminalText renderer
	 */
	syncCursor(): void {
		const buffer = this.xterm.buffer.active;

		// Check if viewport is scrolled away from cursor
		const cursorActualLine = buffer.baseY + buffer.cursorY;
		const viewportStart = buffer.viewportY;
		const viewportEnd = viewportStart + this.xterm.rows - 1;
		const isScrolledAway =
			cursorActualLine < viewportStart || cursorActualLine > viewportEnd;

		if (isScrolledAway) {
			this.renderTarget.setCursorVisible(false);
		} else {
			this.renderTarget.setCursorVisible(true);
			const cursorCol = buffer.cursorX;
			const cursorRowInViewport = cursorActualLine - viewportStart;
			this.renderTarget.setCursorPosition(cursorCol, cursorRowInViewport);
		}
	}

	/**
	 * Manually trigger a full sync (buffer + cursor)
	 * Call this after writing to XTerm or on resize
	 */
	sync(): void {
		this.syncBuffer();
		this.syncCursor();
	}

	onMouseEvent(handler: (event: CRTMouseEvent) => void): () => void {
		this.mouseEventHandlers.add(handler);
		return () => {
			this.mouseEventHandlers.delete(handler);
		};
	}

	setHoverRange(range: Parameters<TerminalText["setHoverRange"]>[0]): void {
		this.renderTarget.setHoverRange(range);
	}

	/**
	 * Setup mouse selection handlers on a container element
	 * This enables text selection in the terminal
	 */
	setupMouseSelection(container: HTMLElement): void {
		container.addEventListener("mousedown", (event: MouseEvent) => {
			if (event.button !== 0) return;

			const rect = container.getBoundingClientRect();
			const x = event.clientX - rect.left;
			const y = event.clientY - rect.top;
			const gridPos = this.terminalText.pixelToGrid(x, y);

			const viewportY = this.xterm.buffer.active.viewportY;
			const absPos = { col: gridPos.col, row: gridPos.row + viewportY };
			this.emitMouseEvent("down", gridPos.col, gridPos.row, event);

			this.isSelecting = true;
			this.selectionStart = absPos;

			this.renderTarget.setSelection(absPos, absPos, viewportY);

			event.preventDefault();
		});

		container.addEventListener("mousemove", (event: MouseEvent) => {
			const rect = container.getBoundingClientRect();
			const x = event.clientX - rect.left;
			const y = event.clientY - rect.top;
			const gridPos = this.terminalText.pixelToGrid(x, y);
			this.emitMouseEvent("move", gridPos.col, gridPos.row, event);

			if (!this.isSelecting || !this.selectionStart) return;

			const viewportY = this.xterm.buffer.active.viewportY;
			const absPos = { col: gridPos.col, row: gridPos.row + viewportY };

			this.renderTarget.setSelection(this.selectionStart, absPos, viewportY);
		});

		container.addEventListener("mouseup", (event: MouseEvent) => {
			if (event.button !== 0) return;

			const rect = container.getBoundingClientRect();
			const x = event.clientX - rect.left;
			const y = event.clientY - rect.top;
			const gridPos = this.terminalText.pixelToGrid(x, y);
			this.emitMouseEvent("up", gridPos.col, gridPos.row, event);

			if (this.isSelecting && this.selectionStart) {
				const viewportY = this.xterm.buffer.active.viewportY;
				const absPos = { col: gridPos.col, row: gridPos.row + viewportY };

				// Single click (no drag) - clear selection
				if (
					absPos.col === this.selectionStart.col &&
					absPos.row === this.selectionStart.row
				) {
					this.renderTarget.clearSelection();
				} else {
					this.renderTarget.setSelection(
						this.selectionStart,
						absPos,
						viewportY,
					);
					this.copySelectionToClipboard();
				}
			}

			this.isSelecting = false;
			this.selectionStart = null;

			this.xterm.focus();
		});

		container.addEventListener("mouseleave", () => {
			this.isSelecting = false;
			this.selectionStart = null;
			this.emitMouseEvent("leave", 0, 0, undefined);
		});

		// Wheel scrolling
		container.addEventListener(
			"wheel",
			(event: WheelEvent) => {
				const lines =
					Math.sign(event.deltaY) *
					Math.max(1, Math.floor(Math.abs(event.deltaY) / 50));
				this.xterm.scrollLines(lines);
				this.sync();
				event.preventDefault();
			},
			{ passive: false },
		);

		// Right-click: copy if text is selected, paste if not
		container.addEventListener("contextmenu", (event: MouseEvent) => {
			event.preventDefault();

			const selection = this.renderTarget.getSelection();
			const hasSelection =
				selection.start &&
				selection.end &&
				(selection.start.row !== selection.end.row ||
					selection.start.col !== selection.end.col);

			if (hasSelection) {
				// Copy selected text to clipboard
				this.copySelectionToClipboard();
			} else {
				// Paste from clipboard
				navigator.clipboard
					.readText()
					.then((text) => {
						if (text) {
							this.xterm.paste(text);
						}
						this.xterm.focus();
					})
					.catch((err) => {
						console.warn("Could not read from clipboard:", err);
						this.xterm.focus();
					});
			}
		});
	}

	private emitMouseEvent(
		type: CRTMouseEvent["type"],
		col: number,
		row: number,
		event: MouseEvent | undefined,
	): void {
		if (this.mouseEventHandlers.size === 0) return;

		const viewportY = this.xterm.buffer.active.viewportY;
		const absRow = row + viewportY;
		const lineText =
			this.xterm.buffer.active.getLine(absRow)?.translateToString(true) ?? "";

		const mouseEvent: CRTMouseEvent = {
			type,
			col,
			row,
			viewportY,
			button: event?.button ?? -1,
			buttons: event?.buttons ?? 0,
			altKey: event?.altKey ?? false,
			ctrlKey: event?.ctrlKey ?? false,
			shiftKey: event?.shiftKey ?? false,
			lineText,
		};

		for (const handler of this.mouseEventHandlers) {
			handler(mouseEvent);
		}
	}

	/**
	 * Copy current selection to clipboard
	 */
	private copySelectionToClipboard(): void {
		const selection = this.renderTarget.getSelection();
		if (!selection.start || !selection.end) return;

		const buffer = this.xterm.buffer.active;

		let startRow = selection.start.row;
		let startCol = selection.start.col;
		let endRow = selection.end.row;
		let endCol = selection.end.col;

		// Normalize selection
		if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
			[startRow, endRow] = [endRow, startRow];
			[startCol, endCol] = [endCol, startCol];
		}

		const selectedLines: string[] = [];
		for (let row = startRow; row <= endRow; row++) {
			const line = buffer.getLine(row);
			if (!line) {
				selectedLines.push("");
				continue;
			}

			const lineText = line.translateToString(true);
			let lineStart = 0;
			let lineEnd = lineText.length;

			if (row === startRow) lineStart = startCol;
			if (row === endRow) lineEnd = endCol + 1;

			selectedLines.push(lineText.slice(lineStart, lineEnd));
		}

		const selectedText = selectedLines.join("\n");

		if (selectedText) {
			navigator.clipboard.writeText(selectedText).catch((err) => {
				console.warn("Could not copy to clipboard:", err);
			});
		}
	}

	/**
	 * Get the underlying XTerm instance
	 */
	getXTerm(): Terminal {
		return this.xterm;
	}

	/**
	 * Get the TerminalText renderer
	 */
	getTerminalText(): TerminalText {
		return this.terminalText;
	}

	/**
	 * Dispose of resources and event listeners
	 */
	dispose(): void {
		this.disposed = true;
	}
}
