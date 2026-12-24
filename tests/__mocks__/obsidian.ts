// Mock Obsidian API for testing

export const apiVersion = '1.13.0';

export abstract class TAbstractFile {
  path!: string;
  name!: string;
}

export class TFile extends TAbstractFile {
  extension!: string;
  stat: { mtime: number; ctime: number; size: number } = { mtime: 0, ctime: 0, size: 0 };
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

export class App {
  vault: Vault;
  workspace: Workspace;

  constructor() {
    this.vault = new Vault();
    this.workspace = new Workspace();
  }
}

export class Vault {
  adapter: any = new DataAdapter();
  configDir: string = '.obsidian';

  getName(): string {
    return 'test-vault';
  }

  getRoot(): any {
    return {
      children: []
    };
  }

  getAbstractFileByPath(path: string): any {
    return null;
  }

  read(file: any): Promise<string> {
    return Promise.resolve('test content');
  }

  readBinary(file: any): Promise<ArrayBuffer> {
    return Promise.resolve(new ArrayBuffer(0));
  }
}

export class DataAdapter {}

export class FileSystemAdapter extends DataAdapter {
  getBasePath(): string {
    return '/test-vault';
  }
}

export class Notice {
  constructor(public message?: string) {}
}

export class Workspace {
  getActiveFile(): any {
    return {
      name: 'test-file.md',
      path: 'test-file.md',
      stat: { mtime: Date.now() }
    };
  }
}

export class Plugin {
  app: App;
  settings: any = {};

  constructor(app: App, manifest: any) {
    this.app = app;
  }

  addSettingTab(tab: any): void {}
  addCommand(command: any): void {}
  addStatusBarItem(): any {
    return {
      setText: jest.fn()
    };
  }
  loadData(): Promise<any> {
    return Promise.resolve({});
  }
  saveData(data: any): Promise<void> {
    return Promise.resolve();
  }
}

export class PluginSettingTab {
  constructor(app: App, plugin: Plugin) {}
}

export class Modal {}

export class FuzzySuggestModal extends Modal {}

export class TextComponent {
  inputEl = { value: '' };
  private changed?: (value: string) => unknown;

  setPlaceholder(placeholder: string) { return this; }
  setValue(value: string) { this.inputEl.value = value; return this; }
  onChange(cb: (value: string) => unknown) { this.changed = cb; return this; }

  /** Not in Obsidian: enters a value the way a user would. */
  type(value: string): void {
    this.setValue(value);
    this.changed?.(value);
  }
}

export class ButtonComponent {
  buttonEl = { classList: { add: jest.fn(), remove: jest.fn() } };
  private clicked?: () => unknown;

  setButtonText(text: string) { return this; }
  setClass(cls: string) { return this; }
  onClick(cb: () => unknown) { this.clicked = cb; return this; }

  /** Not in Obsidian: clicks the button and waits for its handler. */
  async click(): Promise<void> {
    await this.clicked?.();
  }
}

export class Setting {
  components: unknown[] = [];

  constructor(containerEl: any) {}
  setName(name: string) { return this; }
  setDesc(desc: string) { return this; }
  addToggle(cb: any) { return this; }
  addText(cb: any) { return this.add(new TextComponent(), cb); }
  addButton(cb: any) { return this.add(new ButtonComponent(), cb); }

  private add(component: unknown, cb: any) {
    this.components.push(component);
    cb(component);
    return this;
  }
}

export function normalizePath(path: string): string {
  // Simple normalization for testing
  return path.replace(/\\/g, '/');
}

// Minimal implementation of Obsidian's getAllTags utility for tests
// Accepts a metadata cache-like object and returns a flat list of tags with leading '#'
export function getAllTags(cache: any): string[] {
  if (!cache) return [];
  const out = new Set<string>();

  // From cache.tags: [{ tag: '#foo' }, { tag: '#foo/bar' }]
  if (Array.isArray(cache.tags)) {
    for (const t of cache.tags) {
      const raw = typeof t === 'string' ? t : t?.tag;
      if (!raw) continue;
      const norm = raw.startsWith('#') ? raw : `#${raw}`;
      out.add(norm);
    }
  }

  // From frontmatter.tags: 'foo', ['foo', 'bar'], or ['#foo/bar']
  const fmTags = cache.frontmatter?.tags;
  if (fmTags) {
    const list = Array.isArray(fmTags) ? fmTags : [fmTags];
    for (const rawItem of list) {
      if (!rawItem) continue;
      const raw = String(rawItem).trim();
      const norm = raw.startsWith('#') ? raw : `#${raw}`;
      out.add(norm);
    }
  }

  return Array.from(out);
}