/** Windows path rules, run on any platform. */
import type { App } from 'obsidian';
import type { SecurePathValidator as Validator } from '../../src/security/path-validator';

jest.mock('path', () => jest.requireActual<{ win32: object }>('path').win32);

describe('SecurePathValidator on Windows', () => {
  let validator: Validator;
  beforeAll(async () => {
    const { SecurePathValidator } = await import('../../src/security/path-validator');
    validator = new SecurePathValidator({ vault: { adapter: { basePath: 'C:\\vault' } } } as unknown as App);
  });

  it('keeps ordinary paths', () => {
    expect(validator.validatePath('notes\\a.md')).toBe('notes/a.md');
    expect(validator.normalizeIndexedPath('notes/a.md')).toBe('notes/a.md');
  });

  // `C:x` is relative to the current folder of drive C, so the drive letter
  // disappears and a scheme that was behind it comes to the front.
  it.each(['C:file:\\etc\\x', 'C:file:/etc/x', 'C:file:etc/x'])('refuses %j, which resolves to a file: path', (path) => {
    expect(() => validator.validatePath(path)).toThrow('Absolute paths are not allowed');
    expect(validator.normalizeIndexedPath(path)).toBeNull();
  });

  it.each(['D:/x.md', 'C:/Windows/x.md'])('does not treat %j as a path in the vault', (path) => {
    expect(validator.normalizeIndexedPath(path)).toBeNull();
  });
});
