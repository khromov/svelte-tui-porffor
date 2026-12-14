// A minimal Svelte custom renderer: nodes are plain objects, and serialize() prints a tree as HTML.
import { createRenderer } from 'svelte/renderer';

/**
 * @typedef {{
 *   type: 'fragment' | 'element' | 'text' | 'comment';
 *   parent: Node | null;
 *   children: Node[];
 *   name: string;
 *   data: string;
 *   attributes: Map<string, unknown>;
 * }} Node
 */

/** @param {Node['type']} type @returns {Node} */
function node(type) {
	return { type, parent: null, children: [], name: '', data: '', attributes: new Map() };
}

/** @param {Node} n */
function detach(n) {
	if (n.parent === null) return;
	n.parent.children.splice(n.parent.children.indexOf(n), 1);
	n.parent = null;
}

export default createRenderer({
	createFragment: () => node('fragment'),
	createElement(name) {
		const element = node('element');
		element.name = name;
		return element;
	},
	createText(data) {
		const text = node('text');
		text.data = data;
		return text;
	},
	createComment(data) {
		const comment = node('comment');
		comment.data = data;
		return comment;
	},

	getNodeType: (n) => n.type,
	getText: (n) => n.data,
	setText(n, text) {
		n.data = text;
	},

	getAttribute: (element, name) => /** @type {any} */ (element.attributes.get(name) ?? null),
	setAttribute(element, name, value) {
		element.attributes.set(name, value);
	},
	removeAttribute(element, name) {
		element.attributes.delete(name);
	},
	hasAttribute: (element, name) => element.attributes.has(name),

	getParent: (n) => n.parent,
	getFirstChild: (n) => n.children[0] ?? null,
	getLastChild: (n) => n.children[n.children.length - 1] ?? null,
	getNextSibling(n) {
		if (n.parent === null) return null;
		const siblings = n.parent.children;
		return siblings[siblings.indexOf(n) + 1] ?? null;
	},

	// like the DOM: inserting a fragment moves its children
	insert(parent, n, anchor) {
		/** @type {Node[]} */
		let nodes;
		if (n.type === 'fragment') {
			nodes = n.children;
			n.children = [];
		} else {
			detach(n);
			nodes = [n];
		}
		const at = anchor ? parent.children.indexOf(anchor) : parent.children.length;
		parent.children.splice(at, 0, ...nodes);
		for (const child of nodes) child.parent = parent;
	},
	remove: detach,

	addEventListener() {},
	removeEventListener() {}
});

/** @param {Node} n @returns {string} */
export function serialize(n) {
	if (n.type === 'text') return n.data;
	if (n.type === 'comment') return `<!--${n.data}-->`;
	const inner = n.children.map(serialize).join('');
	if (n.type === 'fragment') return inner;
	let attributes = '';
	for (const [name, value] of n.attributes) attributes += ` ${name}="${value}"`;
	return `<${n.name}${attributes}>${inner}</${n.name}>`;
}
