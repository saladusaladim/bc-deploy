import type { VersionBumpPart } from './types';

const VERSION_PATTERN = /^\d+\.\d+\.\d+\.\d+$/;

export function isValidVersion(value: string): boolean {
  return VERSION_PATTERN.test(value.trim());
}

export function parseVersion(value: string | undefined | null): [number, number, number, number] | null {
  if (!value) {
    return null;
  }
  const cleaned = value.trim().replace(/^v/i, '');
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    return null;
  }
  const parts = [match[1], match[2] ?? '0', match[3] ?? '0', match[4] ?? '0'].map((part) => Number(part));
  if (parts.some((part) => !Number.isSafeInteger(part))) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

/**
 * Compares two dotted versions. Missing segments count as zero.
 * Invalid versions sort before valid versions and are then compared as text.
 */
export function compareVersions(left: string | undefined | null, right: string | undefined | null): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a && b) {
    for (let index = 0; index < 4; index += 1) {
      if (a[index] !== b[index]) {
        return a[index] > b[index] ? 1 : -1;
      }
    }
    return 0;
  }
  if (a) {
    return 1;
  }
  if (b) {
    return -1;
  }
  const leftText = (left ?? '').trim();
  const rightText = (right ?? '').trim();
  return leftText === rightText ? 0 : leftText > rightText ? 1 : -1;
}

/** True when installedVersion meets the minimum version. An empty requirement is always satisfied. */
export function isVersionAtLeast(installedVersion: string | undefined, requiredVersion: string | undefined): boolean {
  if (!requiredVersion || !requiredVersion.trim()) {
    return true;
  }
  if (!installedVersion) {
    return false;
  }
  return compareVersions(installedVersion, requiredVersion) >= 0;
}

export function incrementVersion(version: string, part: VersionBumpPart): string {
  const parsed = parseVersion(version);
  if (!parsed) {
    throw new Error(`'${version}' is not a valid version. Expected major.minor.build.revision.`);
  }
  const [major, minor, build, revision] = parsed;
  switch (part) {
    case 'major':
      return `${major + 1}.0.0.0`;
    case 'minor':
      return `${major}.${minor + 1}.0.0`;
    case 'build':
      return `${major}.${minor}.${build + 1}.0`;
    case 'revision':
      return `${major}.${minor}.${build}.${revision + 1}`;
  }
}

export function normalizeVersion(value: string | undefined | null): string {
  const parsed = parseVersion(value);
  return parsed ? parsed.join('.') : (value ?? '').trim();
}
