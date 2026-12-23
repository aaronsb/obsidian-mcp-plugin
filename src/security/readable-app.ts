import type { App, MetadataCache, TAbstractFile, TFile, Vault } from 'obsidian';

/** The checks behind the view. ObsidianAPI implements them; SecureObsidianAPI applies every path rule. */
export interface PathRules {
  canRead(path: string): boolean;
  hasPathRules(): boolean;
}

/**
 * A copy of `target` with some properties replaced. Everything else is inherited,
 * and the original is not changed. A getter in `overrides` stays a getter.
 */
export function withOverrides<T extends object>(target: T, overrides: object): T {
  return Object.create(target, Object.getOwnPropertyDescriptors(overrides)) as T;
}

/**
 * The app as an agent may see it: files the path rules exclude do not exist.
 *
 * For tools that explore the vault themselves, such as graph search. They start
 * from a file list, follow links and read what they find, so they never pass a
 * path to a validated operation. With this view there is no check for a tool to
 * forget. The rules are read on every call, so a change applies at once.
 */
export function readableApp(app: App, rules: PathRules): App {
  const visible = <T extends TAbstractFile>(files: T[]): T[] =>
    rules.hasPathRules() ? files.filter((file) => rules.canRead(file.path)) : files;
  const orNull = <T extends TAbstractFile>(file: T | null): T | null =>
    file && rules.canRead(file.path) ? file : null;

  const readableVault = (vault: Vault): Vault => withOverrides(vault, {
    getFiles: (): TFile[] => visible(vault.getFiles()),
    getMarkdownFiles: (): TFile[] => visible(vault.getMarkdownFiles()),
    getAllLoadedFiles: (): TAbstractFile[] => visible(vault.getAllLoadedFiles()),
    getAbstractFileByPath: (path: string) => orNull(vault.getAbstractFileByPath(path)),
    getFileByPath: (path: string) => orNull(vault.getFileByPath(path)),
  });
  const readableCache = (cache: MetadataCache): MetadataCache => withOverrides(cache, {
    getFirstLinkpathDest: (link: string, source: string) => orNull(cache.getFirstLinkpathDest(link, source)),
    get resolvedLinks() {
      const links = cache.resolvedLinks;
      if (!links || !rules.hasPathRules()) return links;
      return Object.fromEntries(Object.entries(links).filter(([source]) => rules.canRead(source)));
    },
  });

  return withOverrides(app, {
    get vault() { return readableVault(app.vault); },
    get metadataCache() { return readableCache(app.metadataCache); },
  });
}
