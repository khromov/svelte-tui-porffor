import { render } from 'opentui-svelte';
import Calculator from './Calculator.svelte';

const { renderer } = await render(Calculator, {
	renderer: { exitOnCtrlC: true }
});

// the component destroys the renderer on `q` (and OpenTUI on Ctrl+C); exit once it has restored the terminal
await renderer.closed;
process.exit(0);
