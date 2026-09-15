/**
 * cellUtils - Shared terminal cell extraction helpers.
 *
 * Extracts per-cell character, colors, and text attributes from an xterm
 * IBufferCell so that both the projection connector (XTermConnector) and the
 * native renderer addon (CRTCanvasRenderer) draw identical content.
 */

import type { IBufferCell } from "@xterm/xterm";

/**
 * Standard ANSI 256-color palette.
 * Indices 0-7: standard colors
 * Indices 8-15: bright colors
 * Indices 16-231: 6x6x6 color cube
 * Indices 232-255: grayscale ramp
 */
export const ANSI_256_PALETTE: string[] = (() => {
	const palette: string[] = new Array(256);

	// Standard colors (0-7)
	palette[0] = "#000000"; // Black
	palette[1] = "#aa0000"; // Red
	palette[2] = "#00aa00"; // Green
	palette[3] = "#aa5500"; // Yellow
	palette[4] = "#0000aa"; // Blue
	palette[5] = "#aa00aa"; // Magenta
	palette[6] = "#00aaaa"; // Cyan
	palette[7] = "#aaaaaa"; // White

	// Bright colors (8-15)
	palette[8] = "#555555"; // Bright Black
	palette[9] = "#ff5555"; // Bright Red
	palette[10] = "#55ff55"; // Bright Green
	palette[11] = "#ffff55"; // Bright Yellow
	palette[12] = "#5555ff"; // Bright Blue
	palette[13] = "#ff55ff"; // Bright Magenta
	palette[14] = "#55ffff"; // Bright Cyan
	palette[15] = "#ffffff"; // Bright White

	// 6x6x6 color cube (16-231)
	const cubeValues = [0, 95, 135, 175, 215, 255];
	for (let r = 0; r < 6; r++) {
		for (let g = 0; g < 6; g++) {
			for (let b = 0; b < 6; b++) {
				const index = 16 + r * 36 + g * 6 + b;
				const rr = cubeValues[r].toString(16).padStart(2, "0");
				const gg = cubeValues[g].toString(16).padStart(2, "0");
				const bb = cubeValues[b].toString(16).padStart(2, "0");
				palette[index] = `#${rr}${gg}${bb}`;
			}
		}
	}

	// Grayscale ramp (232-255)
	for (let i = 0; i < 24; i++) {
		const v = (8 + i * 10).toString(16).padStart(2, "0");
		palette[232 + i] = `#${v}${v}${v}`;
	}

	return palette;
})();

/**
 * Convert an xterm IBufferCell's color to a CSS color string.
 * Handles default, palette (256-color), and RGB (truecolor) modes.
 *
 * @param cell - The xterm buffer cell
 * @param isForeground - true for foreground color, false for background
 * @returns CSS color string or null for default
 */
export function cellColorToCSS(
	cell: IBufferCell,
	isForeground: boolean,
): string | null {
	if (isForeground) {
		if (cell.isFgDefault()) {
			return null; // default foreground
		}
		if (cell.isFgRGB()) {
			// True color (24-bit): color number encodes R, G, B
			const color = cell.getFgColor();
			const r = (color >>> 16) & 0xff;
			const g = (color >>> 8) & 0xff;
			const b = color & 0xff;
			return `rgb(${r},${g},${b})`;
		}
		if (cell.isFgPalette()) {
			const index = cell.getFgColor();
			if (index >= 0 && index < 256) {
				return ANSI_256_PALETTE[index];
			}
		}
		// Fallback: try palette lookup from raw color number
		const color = cell.getFgColor();
		if (color >= 0 && color < 256) {
			return ANSI_256_PALETTE[color];
		}
		return null;
	}

	// Background
	if (cell.isBgDefault()) {
		return null; // default background
	}
	if (cell.isBgRGB()) {
		const color = cell.getBgColor();
		const r = (color >>> 16) & 0xff;
		const g = (color >>> 8) & 0xff;
		const b = color & 0xff;
		return `rgb(${r},${g},${b})`;
	}
	if (cell.isBgPalette()) {
		const index = cell.getBgColor();
		if (index >= 0 && index < 256) {
			return ANSI_256_PALETTE[index];
		}
	}
	const color = cell.getBgColor();
	if (color >= 0 && color < 256) {
		return ANSI_256_PALETTE[color];
	}
	return null;
}

/**
 * Extracted, renderer-agnostic cell data.
 */
export interface ExtractedCell {
	char: string;
	width: number;
	fg: string | null;
	bg: string | null;
	bold: boolean;
	dim: boolean;
	italic: boolean;
	underline: boolean;
	inverse: boolean;
	strikethrough: boolean;
}

/**
 * Extract renderer-agnostic cell data from an xterm IBufferCell.
 */
export function extractCell(cell: IBufferCell | undefined): ExtractedCell {
	if (!cell) {
		return {
			char: "",
			width: 1,
			fg: null,
			bg: null,
			bold: false,
			dim: false,
			italic: false,
			underline: false,
			inverse: false,
			strikethrough: false,
		};
	}

	return {
		char: cell.getChars(),
		width: cell.getWidth(),
		fg: cellColorToCSS(cell, true),
		bg: cellColorToCSS(cell, false),
		bold: !!cell.isBold(),
		dim: !!cell.isDim(),
		italic: !!cell.isItalic(),
		underline: !!cell.isUnderline(),
		inverse: !!cell.isInverse(),
		strikethrough: !!cell.isStrikethrough(),
	};
}
