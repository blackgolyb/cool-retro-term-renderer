/**
 * CRTRendererAddon - registers CRTCanvasRenderer as xterm's active renderer.
 *
 * Mirrors the activation flow of the official @xterm/addon-webgl:
 *   - activate(): pull the internal renderService and call setRenderer(...)
 *   - dispose(): restore the default (DOM) renderer and refresh dimensions
 *
 * Requires the terminal to be opened before/while loading the addon. In the
 * freedom the terminal element must be visible to IntersectionObserver so
 * RenderService keeps firing renderRows() (opacity:0 is fine, it still
 * intersects).
 */

import type { ITerminalAddon, Terminal } from "@xterm/xterm";
import { CRTCanvasRenderer } from "./CRTCanvasRenderer";
import type { CRTRenderLayout } from "./types";

export interface CRTRendererAddonOptions {
	getLayout: () => CRTRenderLayout;
	getBackground: () => string;
	getForeground: () => string;
	onUpdated: () => void;
}

export class CRTRendererAddon implements ITerminalAddon {
	private terminal: Terminal | undefined;
	private renderer: CRTCanvasRenderer | undefined;

	constructor(private readonly options: CRTRendererAddonOptions) {}

	public activate(terminal: Terminal): void {
		const core = (terminal as unknown as { _core: any })._core;
		if (!terminal.element) {
			core.onWillOpen(() => this.activate(terminal));
			return;
		}
		this.terminal = terminal;

		// The app drives all keyboard input itself, so xterm must never
		// capture focus or fire its native onData path (that would double
		// everything and steal the app's keyboard/mouse focus). A disabled
		// textarea cannot be focused or typed into, while xterm.paste() (the
		// app's paste path) keeps working programmatically.
		this.disableNativeInput();

		this.renderer = new CRTCanvasRenderer({
			terminal,
			getLayout: this.options.getLayout,
			getBackground: this.options.getBackground,
			getForeground: this.options.getForeground,
			onUpdated: this.options.onUpdated,
		});

		core._renderService.setRenderer(this.renderer);
	}

	public getRenderer(): CRTCanvasRenderer | undefined {
		return this.renderer;
	}

	private disableNativeInput(): void {
		const textarea = this.terminal?.textarea;
		if (textarea) {
			textarea.disabled = true;
			textarea.readOnly = true;
		}
	}

	public dispose(): void {
		if (!this.terminal) {
			return;
		}

		const core = (this.terminal as unknown as { _core: any })._core;

		// If the terminal is being disposed, ignore.
		if (core._store?._isDisposed) {
			this.renderer?.dispose();
			this.renderer = undefined;
			this.terminal = undefined;
			return;
		}

		// Restore the default DOM renderer.
		if (core._renderService) {
			core._renderService.setRenderer(core._createRenderer());
			core._renderService.handleResize(
				this.terminal.cols,
				this.terminal.rows,
			);
		}

		// Re-enable native input so the terminal behaves normally again.
		const textarea = this.terminal.textarea;
		if (textarea) {
			textarea.disabled = false;
			textarea.readOnly = false;
		}

		this.renderer?.dispose();
		this.renderer = undefined;
		this.terminal = undefined;
	}
}