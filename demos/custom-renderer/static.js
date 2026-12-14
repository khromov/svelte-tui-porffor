import { mount, flushSync } from 'svelte';
import renderer, { serialize } from './renderer.js';
import Static from './Static.svelte';

const target = renderer.createFragment();
mount(Static, { target, renderer });
flushSync();
console.log(serialize(target));
