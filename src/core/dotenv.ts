const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parseQuotedValue(raw: string): string {
  const quote = raw[0];
  if (quote === '"') {
    let result = '';
    for (let index = 1; index < raw.length; index += 1) {
      const char = raw[index];
      if (char === '\\' && index + 1 < raw.length) {
        const next = raw[index + 1];
        index += 1;
        switch (next) {
          case 'n':
            result += '\n';
            break;
          case 'r':
            result += '\r';
            break;
          case 't':
            result += '\t';
            break;
          case '"':
            result += '"';
            break;
          case '\\':
            result += '\\';
            break;
          default:
            result += next;
            break;
        }
        continue;
      }
      if (char === '"') {
        break;
      }
      result += char;
    }
    return result;
  }

  // Single-quoted values are taken literally.
  const end = raw.indexOf("'", 1);
  return end === -1 ? raw.slice(1) : raw.slice(1, end);
}

/**
 * Parses a small, predictable subset of dotenv syntax:
 * comments, blank lines, optional `export`, KEY=value, single/double quoted values, and \n escapes.
 * No variable interpolation is performed.
 */
export function parseDotenv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice('export '.length).trim() : trimmed;
    const equals = withoutExport.indexOf('=');
    if (equals <= 0) {
      continue;
    }
    const key = withoutExport.slice(0, equals).trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      continue;
    }
    const rawValue = withoutExport.slice(equals + 1).trim();
    if (!rawValue) {
      result[key] = '';
    } else if (rawValue.startsWith('"') || rawValue.startsWith("'")) {
      result[key] = parseQuotedValue(rawValue);
    } else {
      const commentIndex = rawValue.search(/\s#/);
      result[key] = (commentIndex >= 0 ? rawValue.slice(0, commentIndex) : rawValue).trim();
    }
  }

  return result;
}

export function formatDotenvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@+-]+$/.test(value)) {
    return value;
  }
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

/**
 * Adds or replaces a single key in dotenv content while keeping comments and key order.
 * Duplicate entries for the same key are removed.
 */
export function upsertDotenv(content: string, key: string, value: string): string {
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new Error(`'${key}' is not a valid environment variable name.`);
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const replacement = `${key}=${formatDotenvValue(value)}`;
  const lines = content === '' ? [] : content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const hadTrailingNewline = content.endsWith('\n') || content.endsWith('\r');
  if (lines.length > 0 && lines[lines.length - 1] === '' && hadTrailingNewline) {
    lines.pop();
  }

  const keyPattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
  let replaced = false;
  const output: string[] = [];
  for (const line of lines) {
    if (keyPattern.test(line)) {
      if (!replaced) {
        output.push(replacement);
        replaced = true;
      }
      continue;
    }
    output.push(line);
  }

  if (!replaced) {
    output.push(replacement);
  }

  return `${output.join(eol)}${eol}`;
}
