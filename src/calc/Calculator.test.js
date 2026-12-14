// Renders the real component with OpenTUI's headless test renderer.
// Needs the Svelte plugin, which bunfig.toml preloads for `bun test`.
import { test, expect, afterEach } from 'bun:test';
import { flushSync } from 'svelte';
import { testRender } from 'opentui-svelte';
import Calculator from './Calculator.svelte';

/** @type {Awaited<ReturnType<typeof testRender>> | null} */
let active = null;

// destroy the renderer even when a test fails, so it doesn't leak into the next one
afterEach(() => {
	active?.renderer.destroy();
	active = null;
});

const setup = async () => {
	const t = (active = await testRender(Calculator, { width: 40, height: 30 }));
	await t.renderOnce();
	const frame = () => t.captureCharFrame().split('\n');
	const settle = async () => {
		flushSync();
		await t.renderOnce();
	};
	return {
		/** the pending operation and the value, from the display box */
		display: () => frame().slice(3, 5).map((line) => line.replace(/[│\s]+/g, ' ').trim()),
		/** @param {string} label @param {number} [button] */
		async click(label, button = 0) {
			const lines = frame();
			const escaped = label.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
			const y = lines.findIndex((line, i) => i > 6 && new RegExp(`│ +${escaped} +│`).test(line));
			expect(y, `key ${label}`).toBeGreaterThan(-1);
			await t.mockMouse.click(lines[y].indexOf(label, 3), y, button);
			await settle();
		},
		/** @param {string} keys */
		async type(keys) {
			for (const ch of keys) {
				if (ch === '\r') t.mockInput.pressEnter();
				else t.mockInput.pressKey(ch);
			}
			await settle();
		},
		/** raw terminal input, parsed by OpenTUI like stdin @param {string} bytes */
		async input(bytes) {
			t.renderer.stdin.emit('data', Buffer.from(bytes));
			await settle();
		}
	};
};

test('keyboard input updates the display', async () => {
	const calc = await setup();
	await calc.type('12+30');
	expect(calc.display()).toEqual(['12 +', '30']);
	await calc.type('\r');
	expect(calc.display()).toEqual(['', '42']);
});

test('clicking keys updates the display', async () => {
	const calc = await setup();
	for (const key of ['7', '*', '6']) await calc.click(key);
	expect(calc.display()).toEqual(['7 *', '6']);
	await calc.click('=');
	expect(calc.display()).toEqual(['', '42']);
	await calc.click('C');
	expect(calc.display()).toEqual(['', '0']);
});

test('division by zero shows Error', async () => {
	const calc = await setup();
	await calc.type('5/0\r');
	expect(calc.display()).toEqual(['', 'Error']);
});

test('only the left mouse button presses keys', async () => {
	const calc = await setup();
	await calc.click('9', 2); // right
	await calc.click('8', 1); // middle
	expect(calc.display()).toEqual(['', '0']);
	await calc.click('9');
	expect(calc.display()).toEqual(['', '9']);
});

test('numpad keys work, keys with modifiers are ignored (kitty keyboard protocol)', async () => {
	const calc = await setup();
	await calc.input('\x1b[57404u'); // numpad 5
	await calc.input('\x1b[57413u'); // numpad +
	await calc.input('\x1b[49;5u'); // Ctrl+1
	await calc.input('\x1b[50;3u'); // Alt+2
	await calc.input('\x1b[113;5u'); // Ctrl+Q: doesn't quit
	await calc.input('\x1b[57401u'); // numpad 2
	expect(calc.display()).toEqual(['5 +', '2']);
	await calc.input('\x1b[57414u'); // numpad Enter
	expect(calc.display()).toEqual(['', '7']);
	expect(active?.renderer.isDestroyed).toBe(false);
});
