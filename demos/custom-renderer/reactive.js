import { mount, flushSync } from 'svelte';
import renderer, { serialize } from './renderer.js';
import Counter from './Counter.svelte';

const target = renderer.createFragment();
const counter = mount(Counter, { target, renderer });
flushSync();
console.log(serialize(target));

for (let i = 0; i < 3; i++) {
	counter.increment();
	flushSync();
	console.log(serialize(target));
}
