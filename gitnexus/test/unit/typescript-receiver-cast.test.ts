/**
 * `stripTsReceiverCast` — TypeScript receiver cast classifier (#4237).
 */
import { describe, it, expect } from 'vitest';
import { stripTsReceiverCast } from '../../src/core/ingestion/languages/typescript/receiver-cast.js';

const cast = (workingText: string, castType: string) => ({
  workingText,
  castType,
  unresolvableCast: false,
  requireCastType: true,
});
const untouched = (text: string) => ({
  workingText: text,
  castType: undefined,
  unresolvableCast: false,
});
const unresolvable = (workingText: string) => ({
  workingText,
  castType: undefined,
  unresolvableCast: true,
});

describe('stripTsReceiverCast', () => {
  it.each([
    ['(x as Svc)', 'x', 'Svc'],
    ['(<Svc>x)', 'x', 'Svc'],
    ['((x as Svc))', 'x', 'Svc'],
    ['(x as unknown as Svc)', 'x', 'Svc'],
    ['(this.repo as Svc)', 'this.repo', 'Svc'],
    ['(getSvc() as Svc)', 'getSvc()', 'Svc'],
    ['(items[0]! as Svc)', 'items[0]!', 'Svc'],
    ['(a?.b as Svc)', 'a?.b', 'Svc'],
    ['((x) as Svc)', 'x', 'Svc'],
  ])('%s casts to the outermost target', (text, operand, type) => {
    expect(stripTsReceiverCast(text)).toEqual(cast(operand, type));
  });

  it.each([
    ['(x as ns.Svc)', 'x'],
    ['(x as Svc[])', 'x'],
    ['(x as Box<Svc>)', 'x'],
    ['(x as Svc | null)', 'x'],
    ['(<Box<Svc>>x)', 'x'],
  ])('%s is a cast whose target cannot be looked up', (text, operand) => {
    expect(stripTsReceiverCast(text)).toEqual(unresolvable(operand));
  });

  it.each([
    'x',
    '(x)',
    '(s!)',
    '(a || b as Svc)',
    '(c ? a : b as Svc)',
    '(() => x as Svc)',
    '(f(a as Svc))',
    '(x as Svc).inner',
    '(a, b as Svc)',
    '(x as )',
  ])('%s is not a cast and stays untouched', (text) => {
    expect(stripTsReceiverCast(text)).toEqual(untouched(text));
  });
});
