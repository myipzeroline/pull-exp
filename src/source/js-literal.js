import { UnsupportedSyntaxError } from './errors.js';

/**
 * Evaluate an acorn AST node that must be a plain data literal (devalue/uneval style).
 * Nothing is ever executed: any call, identifier reference, spread, computed key,
 * getter or template expression is rejected with UnsupportedSyntaxError.
 */
export function evaluateLiteral(node) {
  switch (node?.type) {
    case 'Literal':
      if (node.regex || node.bigint !== undefined) unsupported(node);
      return node.value;

    case 'ArrayExpression':
      return node.elements.map((el) => {
        if (el === null) return undefined;
        if (el.type === 'SpreadElement') unsupported(el);
        return evaluateLiteral(el);
      });

    case 'ObjectExpression': {
      const out = {};
      for (const prop of node.properties) {
        if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init' || prop.method || prop.shorthand) {
          unsupported(prop);
        }
        // defineProperty so a "__proto__" key stays an own data property and never sets the prototype.
        Object.defineProperty(out, propertyKey(prop.key), {
          value: evaluateLiteral(prop.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }

    case 'UnaryExpression': {
      if (node.operator === 'void') {
        if (node.argument.type !== 'Literal') unsupported(node);
        return undefined;
      }
      const value = evaluateLiteral(node.argument);
      if (node.operator === '-' && typeof value === 'number') return -value;
      if (node.operator === '+' && typeof value === 'number') return value;
      if (node.operator === '!') return !value;
      return unsupported(node);
    }

    case 'TemplateLiteral':
      if (node.expressions.length > 0) unsupported(node);
      return node.quasis.map((q) => q.value.cooked).join('');

    case 'Identifier':
      if (node.name === 'undefined') return undefined;
      if (node.name === 'NaN') return NaN;
      if (node.name === 'Infinity') return Infinity;
      return unsupported(node);

    case 'NewExpression': {
      const [arg] = node.arguments;
      if (node.callee.type !== 'Identifier' || node.callee.name !== 'Date' || node.arguments.length !== 1) unsupported(node);
      const value = evaluateLiteral(arg);
      if (typeof value !== 'number' && typeof value !== 'string') unsupported(node);
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) unsupported(node);
      return date.toISOString();
    }

    default:
      return unsupported(node);
  }
}

function propertyKey(key) {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) return String(key.value);
  return unsupported(key);
}

function unsupported(node) {
  throw new UnsupportedSyntaxError(`Unsupported syntax in embedded data: ${node?.type ?? 'unknown'} at offset ${node?.start ?? '?'}`);
}
