import * as acorn from 'acorn';
import { evaluateLiteral } from './js-literal.js';
import { KitDataNotFoundError } from './errors.js';

const SCRIPT_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;

/**
 * Pull SvelteKit's server-rendered node data out of a page.
 *
 * SvelteKit inlines `kit.start(app, element, { node_ids, data: [...], form, error })`.
 * We parse the inline script with acorn (no execution) and evaluate only the `data`
 * array literal. Returns one entry per route node: its `.data` object, or null for
 * null/skip nodes (e.g. `[layoutData, pageData]`).
 */
export function extractKitData(html) {
  let lastError;
  for (const [, code] of String(html).matchAll(SCRIPT_RE)) {
    if (!code.includes('.start(')) continue;
    let ast;
    try {
      ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    } catch (err) {
      lastError = err;
      continue;
    }
    const dataNode = findKitStartData(ast);
    if (!dataNode) continue;
    const nodes = evaluateLiteral(dataNode);
    if (!Array.isArray(nodes)) throw new KitDataNotFoundError('kit.start data is not an array');
    return nodes.map((node) => (node && node.type === 'data' ? node.data : null));
  }
  throw new KitDataNotFoundError('No SvelteKit kit.start data found in page', lastError ? { cause: lastError } : undefined);
}

/** Depth-first search for `<x>.start(a, b, { data: <node> })`; returns the `data` value node. */
function findKitStartData(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'CallExpression' && isStartCall(node)) {
      const options = node.arguments[2];
      const dataProp = options.properties.find(
        (p) => p.type === 'Property' && !p.computed && keyName(p.key) === 'data',
      );
      if (dataProp) return dataProp.value;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') stack.push(child);
      } else if (value && typeof value.type === 'string') {
        stack.push(value);
      }
    }
  }
  return null;
}

function isStartCall(node) {
  const { callee, arguments: args } = node;
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'start' &&
    args.length >= 3 &&
    args[2].type === 'ObjectExpression'
  );
}

function keyName(key) {
  return key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : undefined;
}
