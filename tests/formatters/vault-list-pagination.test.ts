/**
 * vault.list with page and pageSize. The next-page hint starts after the last entry of
 * the page, so every entry of the page has to be in the output.
 */
import { formatFileList } from '../../src/formatters/vault';

const files = Array.from({ length: 77 }, (_, i) => {
  const name = `note-${String(i + 1).padStart(2, '0')}.md`;
  return { path: `technical/${name}`, name, isFolder: false, size: 100 };
});

describe('formatFileList with a paginated response', () => {
  it('should list every file of a page larger than 30', () => {
    const output = formatFileList({
      directory: 'technical',
      files: files.slice(0, 50),
      totalFiles: 77,
      page: 1,
      pageSize: 50,
      totalPages: 2
    });

    expect(output).toContain('- technical/note-31.md');
    expect(output).toContain('- technical/note-50.md');
    expect(output).not.toContain('more files');
    expect(output).toContain('page=2, pageSize=50');
  });

  it('should list every folder of a page larger than 20', () => {
    const output = formatFileList({
      directory: '',
      files: Array.from({ length: 25 }, (_, i) => ({ path: `area-${i + 1}`, name: `area-${i + 1}`, isFolder: true })),
      page: 1,
      pageSize: 25,
      totalPages: 3
    });

    expect(output).toContain('- area-25/');
    expect(output).not.toContain('more folders');
  });
});
