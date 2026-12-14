import { test, expect } from 'bun:test';
import { initial, press, keyFromEvent, format } from './calc.js';

/** @param {string[]} keys */
const run = (keys) => keys.reduce(press, initial).display;

test('digits and decimal point', () => {
	expect(run(['1', '2', '.', '5'])).toBe('12.5');
	expect(run(['0', '0', '7'])).toBe('7');
	expect(run(['.', '5'])).toBe('0.5');
	expect(run(['1', '.', '.', '2'])).toBe('1.2');
});

test('basic operations', () => {
	expect(run(['1', '2', '+', '3', '='])).toBe('15');
	expect(run(['9', '-', '1', '2', '='])).toBe('-3');
	expect(run(['6', '*', '7', '='])).toBe('42');
	expect(run(['1', '/', '4', '='])).toBe('0.25');
});

test('chained operations evaluate left to right', () => {
	expect(run(['2', '+', '3', '*'])).toBe('5');
	expect(run(['2', '+', '3', '*', '4', '='])).toBe('20');
});

test('changing the operator before the next operand', () => {
	expect(run(['8', '+', '-', '3', '='])).toBe('5');
});

test('float noise is rounded', () => {
	expect(run(['.', '1', '+', '.', '2', '='])).toBe('0.3');
	expect(format(1 / 3)).toBe('0.333333333333');
});

test('division by zero is an error, and the next key recovers', () => {
	const s = ['5', '/', '0', '='].reduce(press, initial);
	expect(s.display).toBe('Error');
	expect(s.error).toBe(true);
	expect(press(s, '7').display).toBe('7');
});

test('DEL and C', () => {
	expect(run(['1', '2', '3', 'DEL'])).toBe('12');
	expect(run(['5', 'DEL'])).toBe('0');
	expect(run(['1', '+', '2', 'C'])).toBe('0');
});

test('results keep full precision when used again', () => {
	expect(run(['1', '/', '3', '*', '3', '='])).toBe('1');
	expect(run(['1', '/', '3', '=', '*', '3', '='])).toBe('1');
});

test('a trailing decimal point is dropped once the number is used', () => {
	expect(run(['5', '.', '='])).toBe('5');
	expect(run(['5', '.', '+'])).toBe('5');
	expect(run(['5', '.', '+', '2', '='])).toBe('7');
});

test('no decimal point after the last digit that fits', () => {
	expect(run([...'123456789012', '.'])).toBe('123456789012');
	expect(run([...'12345678901', '.', '5', '6'])).toBe('12345678901.5');
});

test('maps key events', () => {
	expect(keyFromEvent({ name: 'return', sequence: '\r' })).toBe('=');
	expect(keyFromEvent({ name: 'kpenter', sequence: '\x1b[57414u' })).toBe('=');
	expect(keyFromEvent({ name: 'backspace', sequence: '\x7f' })).toBe('DEL');
	expect(keyFromEvent({ name: 'escape', sequence: '\x1b' })).toBe('C');
	expect(keyFromEvent({ name: '7', sequence: '7' })).toBe('7');
	expect(keyFromEvent({ name: 'kp5', sequence: '5' })).toBe('5');
	expect(keyFromEvent({ name: 'x', sequence: 'x' })).toBe('*');
	expect(keyFromEvent({ name: '+', sequence: '+', shift: true })).toBe('+');
	expect(keyFromEvent({ name: 'q', sequence: 'q' })).toBe(null);
});

test('ignores keys with Ctrl, Alt/Option, Meta or Super held', () => {
	expect(keyFromEvent({ name: 'c', sequence: 'c', ctrl: true })).toBe(null);
	expect(keyFromEvent({ name: '1', sequence: '1', ctrl: true })).toBe(null);
	expect(keyFromEvent({ name: '2', sequence: '2', meta: true, option: true })).toBe(null);
	expect(keyFromEvent({ name: '3', sequence: '3', super: true })).toBe(null);
});
