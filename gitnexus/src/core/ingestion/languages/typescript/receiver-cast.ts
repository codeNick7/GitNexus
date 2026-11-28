/**
 * TypeScript receiver cast classifier (#4237) — the TS implementation of the
 * `ScopeResolver.stripReceiverCastExpressions` hook.
 *
 * `(x as Svc).run()`, `(<Svc>x).run()` and `(x as Svc)?.run()` capture the
 * receiver text `(x as Svc)` / `(<Svc>x)`. The cast names the receiver's type
 * exactly, so the target is the cast type, never the operand's declared type.
 *
 * Classification (pure text, no scope access):
 *   1. Peel parentheses that wrap the WHOLE text. With none, the text is not a
 *      parenthesized receiver and is returned untouched.
 *   2. `<T>operand` (angle-bracket assertion) or `operand as T` (the LAST
 *      top-level ` as `, so `x as unknown as Svc` yields `Svc`). Inner layers
 *      (`x as unknown`) are peeled the same way; the outermost type wins.
 *   3. The final operand must be a plain postfix expression — names, `this`,
 *      member access, calls, subscripts, `!`. Anything with a top-level
 *      operator (`a || b as T`, `c ? a : b as T`, `() => x as T`) binds
 *      differently from what a text split suggests, so it is NOT a cast.
 *   4. A simple identifier target becomes `castType`, with `requireCastType`
 *      so an unfound target resolves nothing. Any other target shape
 *      (`ns.T`, `T[]`, `Box<T>`, `A | B`) is `unresolvableCast`.
 *
 * Not string-literal-aware, like the Java classifier: a bracket inside a
 * quoted argument can mis-scan, and such shapes fall through as not-a-cast.
 */

import type { ReceiverCastStrip } from '../../scope-resolution/contract/scope-resolver.js';

const SIMPLE_TYPE_RE = /^[A-Za-z_$][\w$]*$/;
/** Operand after removing balanced bracket groups: names, dots, `!`, `?.`. */
const POSTFIX_OPERAND_RE = /^[A-Za-z_$][\w$]*(?:\s*(?:\??\.\s*#?[A-Za-z_$][\w$]*|!))*$/;
const OPEN = '([{';
const CLOSE = ')]}';
/** Bound on peel iterations (parens plus cast layers); real code needs two or three. */
const MAX_PEEL = 8;

const notACast = (text: string): ReceiverCastStrip => ({
  workingText: text,
  castType: undefined,
  unresolvableCast: false,
});

/** Index of the bracket closing the one at `open`, or -1. `()[]{}` only. */
function matchingClose(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch)) {
      depth--;
      if (depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** `text` with every balanced `()[]{}` group removed, or undefined if unbalanced. */
function withoutGroups(text: string): string | undefined {
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch)) {
      depth--;
      if (depth < 0) return undefined;
    } else if (depth === 0) out += ch;
  }
  return depth === 0 ? out : undefined;
}

/** Start of the last ` as ` outside every bracket group, or -1. */
function lastTopLevelAs(text: string): number {
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];
    if (CLOSE.includes(ch)) depth++;
    else if (OPEN.includes(ch)) depth--;
    else if (depth === 0 && text.startsWith(' as ', i)) return i;
  }
  return -1;
}

/** Index of the `>` closing a leading `<T>` assertion, depth-aware on `<>`. */
function assertionClose(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '<') depth++;
    else if (text[i] === '>' && text[i - 1] !== '=') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function stripTsReceiverCast(text: string): ReceiverCastStrip {
  let working = text.trim();
  let peeledParens = false;
  let castType: string | undefined;
  let unresolvable = false;
  let sawCast = false;

  for (let i = 0; i < MAX_PEEL; i++) {
    if (working.startsWith('(') && matchingClose(working, 0) === working.length - 1) {
      working = working.slice(1, -1).trim();
      peeledParens = true;
      continue;
    }
    let target: string | undefined;
    let operand: string | undefined;
    if (working.startsWith('<')) {
      const close = assertionClose(working);
      if (close <= 1) break;
      target = working.slice(1, close).trim();
      operand = working.slice(close + 1).trim();
    } else {
      const at = lastTopLevelAs(working);
      if (at <= 0) break;
      operand = working.slice(0, at).trim();
      target = working.slice(at + ' as '.length).trim();
    }
    if (operand.length === 0 || target.length === 0) return notACast(text);
    // Only the outermost cast decides the receiver's type.
    if (!sawCast) {
      if (SIMPLE_TYPE_RE.test(target)) castType = target;
      else unresolvable = true;
      sawCast = true;
    }
    working = operand;
  }

  if (!peeledParens || !sawCast) return notACast(text);
  const bare = withoutGroups(working);
  if (bare === undefined || !POSTFIX_OPERAND_RE.test(bare.trim())) return notACast(text);
  if (unresolvable) return { workingText: working, castType: undefined, unresolvableCast: true };
  return { workingText: working, castType, unresolvableCast: false, requireCastType: true };
}
