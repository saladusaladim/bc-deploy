import { describe, expect, it } from 'vitest';
import { formatDotenvValue, parseDotenv, upsertDotenv } from '../src/core/dotenv';

describe('parseDotenv', () => {
  it('parses keys, comments, blank lines, and export prefixes', () => {
    const parsed = parseDotenv(
      ['\uFEFF# comment', '', 'export A=one', 'B = two words ', 'C=', 'INVALID KEY=value', 'NO_EQUALS'].join('\n'),
    );
    expect(parsed).toEqual({ A: 'one', B: 'two words', C: '' });
  });

  it('parses quoted values and escape sequences', () => {
    const parsed = parseDotenv(
      ['DOUBLE="line1\\nline2\\t\\"quoted\\" \\\\ end"', "SINGLE='keep \\n literal'", 'HASH=a#b', 'TRAILING=value # comment'].join(
        '\n',
      ),
    );
    expect(parsed.DOUBLE).toBe('line1\nline2\t"quoted" \\ end');
    expect(parsed.SINGLE).toBe('keep \\n literal');
    expect(parsed.HASH).toBe('a#b');
    expect(parsed.TRAILING).toBe('value');
  });

  it('keeps the last duplicate and handles CRLF', () => {
    const parsed = parseDotenv('A=first\r\nA=second\r\n');
    expect(parsed.A).toBe('second');
  });

  it('does not interpolate values', () => {
    const parsed = parseDotenv('A=hello\nB=${A}_world\nC=$A');
    expect(parsed.B).toBe('${A}_world');
    expect(parsed.C).toBe('$A');
  });
});

describe('formatDotenvValue', () => {
  it('leaves safe values unquoted', () => {
    expect(formatDotenvValue('abc_123-.:/@+')).toBe('abc_123-.:/@+');
  });

  it('quotes and escapes unsafe values', () => {
    expect(formatDotenvValue('a b')).toBe('"a b"');
    expect(formatDotenvValue('a"b\\c\nd\te')).toBe('"a\\"b\\\\c\\nd\\te"');
    expect(formatDotenvValue('')).toBe('""');
  });
});

describe('upsertDotenv', () => {
  it('appends a new key and keeps existing content', () => {
    const before = '# secrets\nA=1\n';
    const after = upsertDotenv(before, 'B', 'two words');
    expect(after).toBe('# secrets\nA=1\nB="two words"\n');
    expect(parseDotenv(after)).toEqual({ A: '1', B: 'two words' });
  });

  it('replaces existing keys and removes duplicates', () => {
    const before = 'A=1\nB=2\n# keep me\nexport A=old\nA=older\nC=3';
    const after = upsertDotenv(before, 'A', 'new-value');
    expect(after).toBe('A=new-value\nB=2\n# keep me\nC=3\n');
    expect(parseDotenv(after)).toEqual({ A: 'new-value', B: '2', C: '3' });
  });

  it('does not replace keys that only share a prefix', () => {
    const after = upsertDotenv('A_LONG=1\nBA=2\n', 'A', '3');
    expect(parseDotenv(after)).toEqual({ A_LONG: '1', BA: '2', A: '3' });
  });

  it('preserves CRLF line endings', () => {
    const after = upsertDotenv('A=1\r\nB=2\r\n', 'C', '3');
    expect(after).toBe('A=1\r\nB=2\r\nC=3\r\n');
  });

  it('writes content for an empty file', () => {
    expect(upsertDotenv('', 'KEY', 'value')).toBe('KEY=value\n');
  });

  it('rejects invalid keys', () => {
    expect(() => upsertDotenv('', 'BAD KEY', 'value')).toThrow();
    expect(() => upsertDotenv('', '', 'value')).toThrow();
  });

  it('round-trips special characters through format and parse', () => {
    const value = '  spaced "quoted" \\ back\nnewline\ttab #hash = equals  ';
    const result = parseDotenv(upsertDotenv('', 'SECRET', value));
    expect(result.SECRET).toBe(value);
  });
});
