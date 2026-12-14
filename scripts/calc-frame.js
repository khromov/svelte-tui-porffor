// Renders the calculator headlessly, types the given keys, and prints the frame with line numbers.
//   bun --preload opentui-svelte/preload scripts/calc-frame.js "12+30="   (= or a real CR evaluates)
import { flushSync } from 'svelte';
import { testRender } from 'opentui-svelte';
import Calculator from '../src/calc/Calculator.svelte';

const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(Calculator, { width: 40, height: 30 });
await renderOnce();
for (const ch of process.argv[2] ?? '') {
	if (ch === '\r') mockInput.pressEnter();
	else mockInput.pressKey(ch);
	flushSync();
}
await renderOnce();
console.log(captureCharFrame().split('\n').map((l, i) => `${String(i).padStart(2)} ${l}`).join('\n'));
renderer.destroy();
