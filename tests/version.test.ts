import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  incrementVersion,
  isVersionAtLeast,
  isValidVersion,
  normalizeVersion,
  parseVersion,
} from '../src/core/version';

describe('version utilities', () => {
  it('validates four-part versions', () => {
    expect(isValidVersion('1.2.3.4')).toBe(true);
    expect(isValidVersion(' 10.0.0.0 ')).toBe(true);
    expect(isValidVersion('1.2.3')).toBe(false);
    expect(isValidVersion('1.2.3.4.5')).toBe(false);
    expect(isValidVersion('abc')).toBe(false);
    expect(isValidVersion('')).toBe(false);
  });

  it('parses versions with optional leading v and missing segments', () => {
    expect(parseVersion('v2.5')).toEqual([2, 5, 0, 0]);
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3, 0]);
    expect(parseVersion('01.02.03.04')).toEqual([1, 2, 3, 4]);
    expect(parseVersion('not-a-version')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.10.0.0', '1.9.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0.0', '1.0.0.0')).toBe(0);
    expect(compareVersions('1.0.0.0', '1.0.0.1')).toBeLessThan(0);
    expect(compareVersions('2.0', '2.0.0.0')).toBe(0);
  });

  it('sorts invalid versions before valid ones', () => {
    expect(compareVersions('1.0.0.0', 'garbage')).toBeGreaterThan(0);
    expect(compareVersions(undefined, '1.0.0.0')).toBeLessThan(0);
    expect(compareVersions(undefined, undefined)).toBe(0);
  });

  it('checks minimum versions', () => {
    expect(isVersionAtLeast('2.0.0.0', '1.9.0.0')).toBe(true);
    expect(isVersionAtLeast('2.0.0.0', '2.0.0.0')).toBe(true);
    expect(isVersionAtLeast('1.9.0.0', '2.0.0.0')).toBe(false);
    expect(isVersionAtLeast(undefined, '1.0.0.0')).toBe(false);
    expect(isVersionAtLeast(undefined, undefined)).toBe(true);
    expect(isVersionAtLeast('1.0.0.0', '  ')).toBe(true);
  });

  it('increments one part at a time and resets lower parts', () => {
    expect(incrementVersion('1.2.3.4', 'major')).toBe('2.0.0.0');
    expect(incrementVersion('1.2.3.4', 'minor')).toBe('1.3.0.0');
    expect(incrementVersion('1.2.3.4', 'build')).toBe('1.2.4.0');
    expect(incrementVersion('1.2.3.4', 'revision')).toBe('1.2.3.5');
    expect(incrementVersion('1.2', 'major')).toBe('2.0.0.0');
    expect(() => incrementVersion('nope', 'major')).toThrow();
  });

  it('normalizes versions for display', () => {
    expect(normalizeVersion('v1.2')).toBe('1.2.0.0');
    expect(normalizeVersion(' 1.2.3.4 ')).toBe('1.2.3.4');
    expect(normalizeVersion('unknown')).toBe('unknown');
    expect(normalizeVersion(null)).toBe('');
  });
});
