/**
 * Peel type-preserving wrappers off a TypeScript member-access receiver.
 *
 * `s!.run()` and `(s).run()` capture `@reference.receiver` as the wrapper
 * node, whose text (`s!`, `(s)`) names no binding, so receiver typing finds
 * nothing (#4233). When the wrapped operand has chain steps
 * (`(a.b)!.run()`), `extractMixedChain` already peels the wrapper and mints a
 * receiver chain. With zero chain steps (`s!` around a bare identifier) the
 * encoder refuses an empty chain, so nothing is minted. This helper covers
 * that zero-step case by returning the bare operand node, so the emitter can
 * re-anchor the receiver capture on it.
 *
 * Only non-null assertions and parentheses are peeled. Both denote exactly
 * their operand's type. Casts (`x as T`, `<T>x`) change the type and are NOT
 * peeled here: reading through one would type the receiver as the operand
 * instead of the cast target.
 */

import type { SyntaxNode } from '../../utils/ast-helpers.js';

const TRANSPARENT_WRAPPERS = new Set(['non_null_expression', 'parenthesized_expression']);

/** Operand node types that need no chain to resolve: a plain name or `this`. */
const BARE_OPERANDS = new Set(['identifier', 'this']);

/** Bound on nested wrappers (`((s)!)`); real code nests one or two deep. */
const MAX_WRAPPER_DEPTH = 4;

/**
 * The bare identifier / `this` operand under one or more non-null or
 * parenthesis wrappers, or `undefined` when `node` is not such a wrapper or
 * the operand is anything else (a member chain, a call, a cast).
 */
export function peelTransparentTsReceiver(
  node: SyntaxNode | undefined | null,
): SyntaxNode | undefined {
  if (node === undefined || node === null) return undefined;
  if (!TRANSPARENT_WRAPPERS.has(node.type)) return undefined;
  let current: SyntaxNode = node;
  for (let i = 0; i < MAX_WRAPPER_DEPTH && TRANSPARENT_WRAPPERS.has(current.type); i++) {
    // A wrapper holds exactly one named child, its operand. Anything else
    // (a comment inside the parens) is not a shape this peel understands.
    if (current.namedChildCount !== 1) return undefined;
    const inner = current.namedChild(0);
    if (inner === null) return undefined;
    current = inner;
  }
  return BARE_OPERANDS.has(current.type) ? current : undefined;
}
