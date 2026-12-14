// Pocket-calculator logic, kept free of UI and runtime APIs so it can be unit tested
// and compiled by Porffor without surprises. Keys: '0'-'9', '.', '+', '-', '*', '/', '=', 'DEL', 'C'.

/**
 * `value` is the exact number behind a computed display (which is rounded to 12 digits), so that
 * results keep full precision when they're used again; it's null while the user types a number.
 * @typedef {{ display: string, value: number | null, acc: number | null, op: string | null, fresh: boolean, error: boolean }} CalcState
 */

/** @type {CalcState} */
export const initial = { display: '0', value: null, acc: null, op: null, fresh: true, error: false };

export const OPS = ['+', '-', '*', '/'];
const MAX_DIGITS = 12;

/** @param {number} a @param {string} op @param {number} b */
function apply(a, op, b) {
	if (op === '+') return a + b;
	if (op === '-') return a - b;
	if (op === '*') return a * b;
	return b === 0 ? NaN : a / b;
}

/** @param {number} n */
export function format(n) {
	if (!Number.isFinite(n)) return 'Error';
	// round away float noise like 0.1 + 0.2 = 0.30000000000000004
	return String(Number(n.toPrecision(MAX_DIGITS)));
}

/** @param {number} n @returns {CalcState} */
function result(n) {
	const display = format(n);
	const error = display === 'Error';
	return { display, value: error ? null : n, acc: null, op: null, fresh: true, error };
}

/** the number on the display, at full precision if it's a result @param {CalcState} s */
function operand(s) {
	return s.value ?? Number(s.display);
}

/** @param {string} display */
function digits(display) {
	return display.replace('-', '').replace('.', '').length;
}

/**
 * @param {CalcState} s
 * @param {string} key
 * @returns {CalcState}
 */
export function press(s, key) {
	if (key === 'C') return initial;
	if (s.error) s = initial;

	// typing: `value` stays null until the number is used
	if (key.length === 1 && key >= '0' && key <= '9') {
		if (s.fresh) return { ...s, display: key, value: null, fresh: false };
		if (digits(s.display) >= MAX_DIGITS) return s;
		return { ...s, display: s.display === '0' ? key : s.display + key };
	}

	if (key === '.') {
		if (s.fresh) return { ...s, display: '0.', value: null, fresh: false };
		if (s.display.includes('.') || digits(s.display) >= MAX_DIGITS) return s;
		return { ...s, display: s.display + '.' };
	}

	if (key === 'DEL') {
		if (s.fresh) return s;
		const display = s.display.slice(0, -1);
		return { ...s, display: display === '' || display === '-' ? '0' : display };
	}

	if (OPS.includes(key)) {
		// a pending operation with a new operand is evaluated first, so 2 + 3 * shows 5
		if (s.op !== null && s.acc !== null && !s.fresh) {
			const n = apply(s.acc, s.op, operand(s));
			const r = result(n);
			return r.error ? r : { ...r, acc: n, op: key };
		}
		const n = operand(s);
		return { ...s, display: format(n), value: n, acc: n, op: key, fresh: true };
	}

	if (key === '=') {
		if (s.op === null || s.acc === null) {
			const n = operand(s);
			return { ...s, display: format(n), value: n, fresh: true };
		}
		return result(apply(s.acc, s.op, operand(s)));
	}

	return s;
}

/**
 * Ctrl, Alt/Option, Meta or Super held: a shortcut, not calculator input. (Shift is fine: it types + and *.)
 * @param {{ ctrl?: boolean, meta?: boolean, option?: boolean, super?: boolean }} event
 */
export function isModified(event) {
	return Boolean(event.ctrl || event.meta || event.option || event.super);
}

/**
 * Maps an OpenTUI key event to a calculator key, or null.
 * @param {{ name?: string, sequence?: string, ctrl?: boolean, meta?: boolean, option?: boolean, super?: boolean }} event
 */
export function keyFromEvent(event) {
	if (isModified(event)) return null;
	const { name, sequence } = event;
	if (name === 'return' || name === 'enter' || name === 'kpenter' || sequence === '=') return '=';
	if (name === 'backspace' || name === 'delete') return 'DEL';
	if (name === 'escape' || sequence === 'c' || sequence === 'C') return 'C';
	if (sequence === 'x' || sequence === 'X') return '*';
	if (sequence !== undefined && sequence.length === 1 && '0123456789.+-*/'.includes(sequence)) return sequence;
	return null;
}
