<script>
	import { getRenderer, onKeyPress } from 'opentui-svelte';
	import { initial, press, keyFromEvent, isModified, format, OPS } from './calc.js';

	const renderer = getRenderer();

	let calc = $state.raw(initial);

	const rows = [
		['7', '8', '9', '/'],
		['4', '5', '6', '*'],
		['1', '2', '3', '-'],
		['C', '0', '.', '+'],
		['DEL', '=']
	];

	const pending = $derived(calc.op !== null && calc.acc !== null ? `${format(calc.acc)} ${calc.op}` : ' ');

	/** @param {string} key */
	function hit(key) {
		calc = press(calc, key);
	}

	onKeyPress((event) => {
		// shortcuts (Ctrl+C is OpenTUI's to handle) aren't calculator input
		if (isModified(event)) return;
		if (event.name === 'q') {
			renderer.destroy();
			return;
		}
		const key = keyFromEvent(event);
		if (key !== null) hit(key);
	});
</script>

<box flexDirection="column" border borderStyle="rounded" title=" Calculator " width={36} padding={1} gap={1}>
	<box flexDirection="column" alignItems="flex-end" border borderStyle="single" paddingRight={1} borderColor="#565f89">
		<text fg="#565f89">{pending}</text>
		<text fg={calc.error ? '#f7768e' : '#c0caf5'}><b>{calc.display}</b></text>
	</box>

	<box flexDirection="column">
		{#each rows as row}
			<box flexDirection="row" gap={1}>
				{#each row as key}
					<box
						border
						borderStyle="rounded"
						height={3}
						flexGrow={1}
						flexBasis={0}
						justifyContent="center"
						alignItems="center"
						borderColor={key === calc.op && calc.fresh ? '#ff9e64' : '#3b4261'}
						onMouseDown={(/** @type {{ button: number }} */ event) => {
							if (event.button === 0) hit(key); // left button only
						}}
					>
						<text fg={key === '=' || OPS.includes(key) ? '#ff9e64' : '#c0caf5'}>{key}</text>
					</box>
				{/each}
			</box>
		{/each}
	</box>

	<text fg="#565f89">Esc clears · q quits</text>
</box>
