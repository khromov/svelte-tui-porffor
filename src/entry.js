import { render } from 'svelte/server';
import App from './App.svelte';

const { head, body } = render(App);
console.log(body);
