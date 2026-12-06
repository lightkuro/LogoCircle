import { describe, expect, it } from 'vitest';
import { autoWay } from './autoWay';

describe('Auto cut-out with no way picked', () => {
  it('uses Fine cut-out in the desktop app once it is downloaded', () => {
    expect(autoWay(false, 'built-in', true, { 'subject-fine': true })).toBe('best');
  });
  it('never turns to BEN3 by itself', () => {
    expect(autoWay(false, 'built-in', true, { 'subject-ben3': true })).toBe('built-in');
    expect(autoWay(false, 'built-in', true, { 'subject-fine': true, 'subject-ben3': true })).toBe('best');
  });
  it('stays built-in until Fine cut-out is downloaded', () => {
    expect(autoWay(false, 'built-in', true, { 'select-subject': true })).toBe('built-in');
  });
  it('keeps a way picked in Settings', () => {
    expect(autoWay(true, 'ben3', true, { 'subject-fine': true, 'subject-ben3': true })).toBe('ben3');
    expect(autoWay(true, 'built-in', true, { 'subject-fine': true })).toBe('built-in');
  });
  it('changes nothing on the web', () => {
    expect(autoWay(false, 'built-in', false, { 'subject-fine': true })).toBe('built-in');
  });
});
