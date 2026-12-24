import { App, TFile, TFolder, TAbstractFile, Command, Notice, apiVersion, getAllTags } from 'obsidian';
import { ObsidianConfig, ObsidianFile, ObsidianFileResponse } from '../types/obsidian';
import { paginateFiles } from './response-limiter';
import { isImageFile as checkIsImageFile, processImageResponse, IMAGE_PROCESSING_PRESETS } from './image-handler';
import { getVersion } from '../version';
import { SearchResult } from './advanced-search';
import { SearchFacade } from './search-facade';
import { MCPIgnoreManager } from '../security/mcp-ignore-manager';
import { Debug } from './debug';
import { readableApp } from '../security/readable-app';
import { BasesAPI } from './bases-api';
import { BaseYAML, BaseQueryResult as BasesQueryResult } from '../types/bases-yaml';
import { InputValidator, ValidationException, ValidationConfig } from '../validation/input-validator';
import { SecurityError } from '../security/path-validator';
import { commandRegistry, listCommands, normalizeAllowlist } from './obsidian-commands';

/** MCP server info used by ObsidianAPI */
interface ObsidianAPIMCPServerInfo {
  isServerRunning(): boolean;
  getConnectionCount(): number;
}

/** Minimal plugin interface for ObsidianAPI dependency */
export interface ObsidianAPIPluginRef {
  settings?: {
    validation?: Partial<ValidationConfig>;
    enableWebFetch?: boolean;
    httpEnabled?: boolean;
    httpsEnabled?: boolean;
    httpPort?: number;
    httpsPort?: number;
    // ADR-204: read per call by executeCommand, so a settings change applies
    // to the next call without a restart.
    commandExecutionAllowlist?: unknown;
    notifyOnCommandExecution?: boolean;
  };
  ignoreManager?: MCPIgnoreManager;
  mcpServer?: ObsidianAPIMCPServerInfo;
  manifest?: { dir?: string };
}

/**
 * Outcome of a dispatched command (ADR-204).
 *
 * `success` means Obsidian dispatched the command: `executeCommandById`
 * returned true, which happens when the callback is invoked. It does NOT mean
 * the command finished. A command that opens a dialog reports success while the
 * dialog waits for the user.
 */
export interface CommandExecutionResult {
  /** True when Obsidian dispatched the command. Not completion. */
  success: boolean;
  commandId: string;
  /** A dialog appeared after dispatch and is waiting for the user. */
  awaitingUserInteraction: boolean;
  /** Present when the caller should not read `success` at face value. */
  warning?: string;
}

/** Dialogs and suggesters that wait on a human (ADR-204 dialog detection). */
const DIALOG_SELECTOR = '.modal-container, .prompt';

/** How long to wait after dispatch before looking for a new dialog. */
const COMMAND_SETTLE_MS = 100;

/** Structured patch parameters for vault file operations */
export interface PatchParams {
  targetType?: string;
  target?: string;
  operation?: string;
  content?: string;
  old_text?: string;
  new_text?: string;
  position?: number;
  text?: string;
  start?: number;
  end?: number;
}

/** File listing detail object */
interface FileDetailObject {
  path: string;
  name: string;
  type: 'file' | 'folder';
  size?: number;
  extension?: string;
  modified?: number;
}

export class ObsidianAPI {
  private app: App;
  private config: ObsidianConfig;
  private plugin?: ObsidianAPIPluginRef; // Reference to the plugin for accessing MCP server info
  private ignoreManager?: MCPIgnoreManager;
  private basesAPI: BasesAPI;
  private validator: InputValidator;
  private searchFacade: SearchFacade;

  constructor(app: App, config?: ObsidianConfig, plugin?: ObsidianAPIPluginRef) {
    this.app = app;
    this.config = config || { apiKey: '', apiUrl: '' };
    this.plugin = plugin;
    this.ignoreManager = plugin?.ignoreManager;
    this.basesAPI = new BasesAPI(app, (path) => this.canRead(path));
    // Search filters and counts whole pages of files, so it must not see excluded ones.
    this.searchFacade = new SearchFacade(readableApp(app, this));

    // Initialize input validator with plugin settings or defaults
    const validationSettings: Partial<ValidationConfig> = plugin?.settings?.validation ?? {};
    this.validator = new InputValidator(validationSettings);

    Debug.log(`ObsidianAPI initialized with ignoreManager: ${!!this.ignoreManager}, enabled: ${this.ignoreManager?.getEnabled()}`);
  }

  // Getter to access the App instance for graph operations
  getApp(): App {
    return this.app;
  }

  // Getter to access the ignore manager so graph traversal can honor exclusions
  getIgnoreManager(): MCPIgnoreManager | undefined {
    return this.ignoreManager;
  }

  /**
   * Whether agents may see this path at all. For code that reads many files
   * through Obsidian or another plugin and so never passes a path to a
   * validated operation. SecureObsidianAPI applies every path rule here.
   */
  canRead(path: string): boolean {
    return !this.ignoreManager?.isExcluded(path);
  }

  /** Whether any rule could make canRead() refuse a path. */
  hasPathRules(): boolean {
    return !!this.ignoreManager?.hasExclusions();
  }

  // Server info
  getServerInfo() {
    const baseInfo = {
      authenticated: true,
      cors: true,
      ok: true,
      service: 'Obsidian MCP Plugin',
      versions: {
        obsidian: apiVersion,
        'self': getVersion()
      }
    };

    // Read Daily Notes plugin config
    const dailyNotesFolder = this.getDailyNotesFolder();

    // Add MCP server connection info if plugin is available
    if (this.plugin?.mcpServer) {
      const mcpServer = this.plugin.mcpServer;
      const pluginSettings = this.plugin.settings;
      return {
        ...baseInfo,
        mcp: {
          running: mcpServer.isServerRunning(),
          httpEnabled: pluginSettings?.httpEnabled,
          httpsEnabled: pluginSettings?.httpsEnabled,
          httpPort: pluginSettings?.httpPort,
          httpsPort: pluginSettings?.httpsPort,
          connections: mcpServer.getConnectionCount() || 0,
          vault: this.app.vault.getName()
        },
        ...(dailyNotesFolder !== undefined && { dailyNotesFolder })
      };
    }

    return { ...baseInfo, ...(dailyNotesFolder !== undefined && { dailyNotesFolder }) };
  }

  /**
   * Get the configured Daily Notes folder from Obsidian's internal plugin.
   */
  private getDailyNotesFolder(): string | undefined {
    try {
      const internalPlugins = (this.app as unknown as Record<string, unknown>).internalPlugins as
        { getPluginById(id: string): { enabled: boolean; instance?: { options?: { folder?: string } } } | null } | undefined;
      if (!internalPlugins) return undefined;

      const dailyNotes = internalPlugins.getPluginById('daily-notes');
      if (dailyNotes?.enabled && dailyNotes.instance?.options?.folder) {
        return dailyNotes.instance.options.folder;
      }
    } catch {
      // Internal plugin API not available
    }
    return undefined;
  }

  // Active file operations
  async getActiveFile(): Promise<ObsidianFile> {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      throw new Error('No active file');
    }

    const content = await this.app.vault.read(activeFile);

    // Extract metadata from cache
    const cache = this.app.metadataCache.getFileCache(activeFile);
    const tags = cache ? (getAllTags(cache) || []) : [];
    const frontmatter = cache?.frontmatter ? { ...cache.frontmatter } : {};

    // Remove position metadata from frontmatter (internal Obsidian data)
    if (frontmatter.position) {
      delete frontmatter.position;
    }

    return {
      path: activeFile.path,
      content,
      tags,
      frontmatter
    };
  }

  async updateActiveFile(content: string) {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      throw new Error('No active file');
    }

    await this.app.vault.modify(activeFile, content);
    return { success: true };
  }

  async appendToActiveFile(content: string) {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      throw new Error('No active file');
    }

    const existingContent = await this.app.vault.read(activeFile);
    await this.app.vault.modify(activeFile, existingContent + content);
    return { success: true };
  }

  async deleteActiveFile() {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      throw new Error('No active file');
    }

    await this.app.fileManager.trashFile(activeFile);
    return { success: true };
  }

  async patchActiveFile(params: PatchParams) {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      throw new Error('No active file');
    }

    return await this.patchVaultFile(activeFile.path, params);
  }

  // Vault file operations
  listFiles(directory?: string): Promise<string[]> {
    const vault = this.app.vault;
    let files: TAbstractFile[];

    if (directory && directory !== '/') {
      const folder = vault.getAbstractFileByPath(directory);
      if (!folder || !(folder instanceof TFolder)) {
        throw new Error(`Directory not found: ${directory}`);
      }
      // Walk the folder tree to collect every descendant. Matches the
      // recursive semantics of vault.getAllLoadedFiles() for the root
      // case, so a caller doesn't see an empty list when a folder only
      // contains subfolders.
      files = [];
      const stack: TAbstractFile[] = [...folder.children];
      while (stack.length > 0) {
        const f = stack.pop()!;
        files.push(f);
        if (f instanceof TFolder) {
          stack.push(...f.children);
        }
      }
    } else {
      files = vault.getAllLoadedFiles();
    }

    // Return file paths, filtering out folders and excluded paths
    const filePaths = files
      .filter(file => file instanceof TFile)
      .map(file => file.path)
      .sort();

    return Promise.resolve(filePaths.filter(path => this.canRead(path)));
  }

  listFilesPaginated(
    directory?: string,
    page: number = 1,
    pageSize: number = 20,
    recursive: boolean = false
  ): Promise<{
    files: Array<{
      path: string;
      name: string;
      type: 'file' | 'folder';
      size?: number;
      extension?: string;
      modified?: number;
    }>;
    page: number;
    pageSize: number;
    totalFiles: number;
    totalPages: number;
    directory?: string;
  }> {
    const vault = this.app.vault;
    let files: TAbstractFile[];

    if (directory && directory !== '/') {
      const folder = vault.getAbstractFileByPath(directory);
      if (!folder || !(folder instanceof TFolder)) {
        throw new Error(`Directory not found: ${directory}`);
      }
      if (recursive) {
        // Walk the tree and keep only files — pagination is over the same
        // flat universe listFiles() returns, so an agent paging through a
        // directory sees a coherent, consistent set of items.
        files = [];
        const stack: TAbstractFile[] = [...folder.children];
        while (stack.length > 0) {
          const f = stack.pop()!;
          if (f instanceof TFile) {
            files.push(f);
          } else if (f instanceof TFolder) {
            stack.push(...f.children);
          }
        }
      } else {
        files = folder.children;
      }
    } else {
      files = vault.getAllLoadedFiles();
    }

    // Create detailed file objects, for what the agent may see
    const fileObjects: FileDetailObject[] = files.filter(file => this.canRead(file.path)).map(file => {
      const isFile = file instanceof TFile;
      const result: FileDetailObject = {
        path: file.path,
        name: file.name,
        type: isFile ? 'file' : 'folder'
      };

      if (isFile) {
        result.size = file.stat.size;
        result.extension = file.extension;
        result.modified = file.stat.mtime;
      }

      return result;
    }).sort((a: FileDetailObject, b: FileDetailObject) => {
      if (recursive) {
        // Match listFiles() — full-path lexicographic. The agent's
        // "use page=N" hint anchors to the same total order, so page
        // boundaries are stable across calls and basename collisions
        // (e.g. two index.md in different subfolders) sort deterministically.
        return a.path.localeCompare(b.path);
      }
      // Level-only mode: folders first, then files by basename — what
      // existing internal callers (cp recursion, isDirectory probe)
      // depend on for tree navigation.
      if (a.type !== b.type) {
        return a.type === 'folder' ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    return Promise.resolve(paginateFiles(fileObjects, page, pageSize, directory));
  }

  async getFile(path: string): Promise<ObsidianFileResponse> {
    // Check if path is excluded
    if (this.ignoreManager && this.ignoreManager.isExcluded(path)) {
      throw new Error(`File not found: ${path}`);
    }
    
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      throw new Error(`File not found: ${path}`);
    }

    // Check if it's an image file
    if (checkIsImageFile(path)) {
      const arrayBuffer = await this.app.vault.readBinary(file);
      return await processImageResponse(path, arrayBuffer, IMAGE_PROCESSING_PRESETS.none);
    }

    // Regular text file
    const content = await this.app.vault.read(file);

    // Extract metadata from cache
    const cache = this.app.metadataCache.getFileCache(file);
    const tags = cache ? (getAllTags(cache) || []) : [];
    const frontmatter = cache?.frontmatter ? { ...cache.frontmatter } : {};

    // Remove position metadata from frontmatter (internal Obsidian data)
    if (frontmatter.position) {
      delete frontmatter.position;
    }

    return {
      path: file.path,
      content,
      tags,
      frontmatter
    };
  }

  async createFile(path: string, content: string) {
    // Validate input
    const validationResult = this.validator.validate('file.create', { path, content });
    if (!validationResult.valid) {
      throw new ValidationException(
        validationResult.errors || [],
        `Validation failed for createFile: ${validationResult.errors?.map(e => e.message).join(', ')}`
      );
    }

    // Check if path is excluded
    if (this.ignoreManager && this.ignoreManager.isExcluded(path)) {
      throw new Error(`Access denied: ${path}`);
    }

    // Ensure directory exists
    const dirPath = path.substring(0, path.lastIndexOf('/'));
    if (dirPath && !this.app.vault.getAbstractFileByPath(dirPath)) {
      await this.ensureDirectoryExists(dirPath);
    }

    const result = await this.withVaultRetry(
      async () => {
        const file = await this.app.vault.create(path, content);
        return {
          success: true,
          path: file.path,
          name: file.name
        };
      },
      'file creation',
      500 // Base delay for file operations
    );
    return result;
  }

  async updateFile(path: string, content: string) {
    // Validate input
    const validationResult = this.validator.validate('file.update', { path, content });
    if (!validationResult.valid) {
      throw new ValidationException(
        validationResult.errors || [],
        `Validation failed for updateFile: ${validationResult.errors?.map(e => e.message).join(', ')}`
      );
    }

    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      throw new Error(`File not found: ${path}`);
    }

    await this.app.vault.modify(file, content);
    // Include `path` so formatFileWrite renders "Updated: <path>" instead of
    // the misleading "Updated: undefined" that masked #210 client-side.
    return { success: true, path };
  }

  async deleteFile(path: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      throw new Error(`File not found: ${path}`);
    }

    await this.app.fileManager.trashFile(file);
    return { success: true, path };
  }

  /**
   * Rename a file via Obsidian's link-preserving rename.
   *
   * Exists so callers never reach for app.fileManager.renameFile directly: the
   * raw call skips the security layer entirely, which let a `../` destination
   * relocate files outside the vault. SecureObsidianAPI overrides this to
   * validate both path and targetPath.
   *
   * Obsidian uses one API for move and rename, but these are kept as separate
   * methods so the security layer can charge each against its own permission —
   * a single method would make permissions.rename dead config.
   */
  async renameFile(path: string, newPath: string) {
    return this.relocateFile(path, newPath);
  }

  /** Move a file. Same Obsidian primitive as renameFile; distinct permission. */
  async moveFile(path: string, newPath: string) {
    return this.relocateFile(path, newPath);
  }

  private async relocateFile(path: string, newPath: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      throw new Error(`File not found: ${path}`);
    }

    await this.app.fileManager.renameFile(file, newPath);
    return { success: true, oldPath: path, newPath };
  }

  async appendToFile(path: string, content: string) {
    // Validate input
    const validationResult = this.validator.validate('file.append', { content });
    if (!validationResult.valid) {
      throw new ValidationException(
        validationResult.errors || [],
        `Validation failed for appendToFile: ${validationResult.errors?.map(e => e.message).join(', ')}`
      );
    }

    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      throw new Error(`File not found: ${path}`);
    }

    const existingContent = await this.app.vault.read(file);

    // Validate combined content size
    const combinedValidation = this.validator.validate('file.append', { content: existingContent + content });
    if (!combinedValidation.valid) {
      throw new ValidationException(
        combinedValidation.errors || [],
        `Validation failed: Combined file size would exceed limit`
      );
    }

    await this.app.vault.modify(file, existingContent + content);
    return { success: true };
  }

  /**
   * Apply one patch to a file. A request either changes the file as asked or
   * throws before anything is written (#327).
   *
   * Three request shapes:
   * - structured: targetType + target + operation (heading, block, frontmatter)
   * - text replacement: oldText + newText, exact match, first occurrence
   * - legacy offsets: operation 'insert' (position, text) or 'delete' (start, end)
   */
  async patchVaultFile(path: string, params: PatchParams) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      throw new Error(`File not found: ${path}`);
    }

    const content = this.applyPatch(await this.app.vault.read(file), params, path);

    await this.app.vault.modify(file, content);
    return { success: true, updated_content: content };
  }

  private applyPatch(content: string, params: PatchParams, path: string): string {
    // Clients often send every optional field, unused ones as ''. Read '' as absent.
    const targetType = params.targetType || undefined;
    const target = params.target || undefined;
    const operation = params.operation || undefined;
    const oldText = params.old_text;

    if (targetType !== undefined || target !== undefined) {
      if (!targetType || !target) {
        throw new Error(
          "edit.patch needs 'targetType' and 'target' together (e.g. targetType='heading', target='Section::Subsection')."
        );
      }
      if (oldText !== undefined || params.new_text !== undefined) {
        throw new Error(
          "edit.patch takes either targetType + target + content or oldText + newText, not both."
        );
      }
      return this.applyStructuredPatch(content, { ...params, targetType, target, operation });
    }

    if (oldText !== undefined) {
      if (operation !== undefined && operation !== 'replace') {
        throw new Error(`edit.patch text replacement takes operation='replace' or none (got '${operation}').`);
      }
      return this.replaceText(content, oldText, params.new_text, path);
    }

    switch (operation) {
      case 'insert': {
        const { position, text } = params;
        if (position === undefined || text === undefined) {
          throw new Error("Patch operation 'insert' requires 'position' and 'text'.");
        }
        if (!Number.isInteger(position) || position < 0 || position > content.length) {
          throw new Error(`Patch operation 'insert' position ${position} is outside 0..${content.length}.`);
        }
        return content.slice(0, position) + text + content.slice(position);
      }
      case 'delete': {
        const { start, end } = params;
        if (start === undefined || end === undefined) {
          throw new Error("Patch operation 'delete' requires 'start' and 'end'.");
        }
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end > content.length) {
          throw new Error(`Patch operation 'delete' range ${start}..${end} is not within 0..${content.length}.`);
        }
        return content.slice(0, start) + content.slice(end);
      }
    }

    throw new Error(
      'edit.patch needs either targetType + target + operation (to patch a heading, block or frontmatter field) ' +
      'or oldText + newText (to replace exact text).'
    );
  }

  private replaceText(content: string, oldText: string, newText: string | undefined, path: string): string {
    if (oldText === '') {
      throw new Error("edit.patch 'oldText' must not be empty.");
    }
    if (newText === undefined) {
      throw new Error("edit.patch requires 'newText' with 'oldText'. Pass newText='' to delete the text.");
    }
    const index = content.indexOf(oldText);
    if (index === -1) {
      throw new Error(`oldText not found in ${path}. edit.patch matches exactly; use edit.window for fuzzy matching.`);
    }
    // Slice rather than String.replace, which would expand $&, $1 and $$ in newText.
    return content.slice(0, index) + newText + content.slice(index + oldText.length);
  }

  private applyStructuredPatch(content: string, params: PatchParams): string {
    const { targetType, target, operation, content: patchContent } = params;

    if (operation !== 'append' && operation !== 'prepend' && operation !== 'replace') {
      const got = operation === undefined ? 'none given' : `got '${operation}'`;
      throw new Error(`edit.patch on a ${String(targetType)} requires 'operation': append, prepend or replace (${got}).`);
    }
    // '' is a deliberate empty value (clear a section, blank a field); absent is a mistake.
    if (patchContent === undefined) {
      throw new Error(`edit.patch on a ${String(targetType)} requires 'content' (pass '' to clear it).`);
    }

    switch (targetType) {
      case 'heading':
        return this.patchHeading(content, target ?? '', operation, patchContent);
      case 'block':
        return this.patchBlock(content, target ?? '', operation, patchContent);
      case 'frontmatter':
        return this.patchFrontmatter(content, target ?? '', operation, patchContent);
      default:
        throw new Error(`Unknown targetType: ${String(targetType)}`);
    }
  }

  private patchHeading(content: string, headingPath: string, operation: string, patchContent: string): string {
    const lines = content.split('\n');
    const headingHierarchy = headingPath.split('::').map(h => h.trim());
    
    // Find the target heading
    let currentLevel = 0;
    let targetLineIndex = -1;
    let endLineIndex = -1;
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
      
      if (headingMatch) {
        const level = headingMatch[1].length;
        const headingText = headingMatch[2].trim();
        
        // Check if we're at the right level in hierarchy
        if (currentLevel < headingHierarchy.length && 
            headingText === headingHierarchy[currentLevel]) {
          currentLevel++;
          
          if (currentLevel === headingHierarchy.length) {
            targetLineIndex = i;
            // Find where this section ends
            for (let j = i + 1; j < lines.length; j++) {
              const nextHeadingMatch = lines[j].match(/^(#{1,6})\s+/);
              if (nextHeadingMatch && nextHeadingMatch[1].length <= level) {
                endLineIndex = j;
                break;
              }
            }
            if (endLineIndex === -1) {
              endLineIndex = lines.length;
            }
            break;
          }
        } else if (level <= currentLevel) {
          // Reset if we've moved to a different section
          currentLevel = 0;
        }
      }
    }
    
    if (targetLineIndex === -1) {
      throw new Error(`Heading not found: ${headingPath}`);
    }
    
    // Apply the operation
    switch (operation) {
      case 'append': {
        // Add content at the end of the section
        // Fix for list continuity - thanks to @that0n3guy (PR #44)
        const lastLine = endLineIndex > 0 ? lines[endLineIndex - 1] : '';
        const isLastLineEmpty = lastLine.trim() === '';
        const listRegex = /^(\s*)([-*+]|\d+\.)\s+/;
        const isPatchList = listRegex.test(patchContent);

        // Find the last non-empty line to check if it's a list
        let lastNonEmptyLine = '';
        let lastNonEmptyIndex = targetLineIndex;
        for (let i = endLineIndex - 1; i >= targetLineIndex + 1; i--) {
          if (lines[i].trim() !== '') {
            lastNonEmptyLine = lines[i];
            lastNonEmptyIndex = i;
            break;
          }
        }
        const isLastNonEmptyLineList = listRegex.test(lastNonEmptyLine);

        if (isLastLineEmpty && isLastNonEmptyLineList && isPatchList) {
          // Preserve list continuity by replacing empty line
          lines.splice(endLineIndex - 1, 1, patchContent);
        } else if (!isLastLineEmpty && isLastNonEmptyLineList && isPatchList) {
          // Append list item without blank line
          lines.splice(endLineIndex, 0, patchContent);
        } else {
          // Default: one blank line after the last content line. Trailing blank
          // lines stay after the appended content, so the section's existing gap
          // is reused rather than doubled (#355).
          // The content's own final newline is dropped when a gap follows.
          const hasGapAfter = lastNonEmptyIndex + 1 < endLineIndex;
          lines.splice(lastNonEmptyIndex + 1, 0, '', hasGapAfter ? patchContent.replace(/\r?\n$/, '') : patchContent);
        }
        break;
      }
      case 'prepend':
        // Add content right after the heading
        lines.splice(targetLineIndex + 1, 0, '', patchContent);
        break;
      case 'replace': {
        // Replace the entire section content (keeping the heading)
        const sectionLines = endLineIndex - targetLineIndex - 1;
        lines.splice(targetLineIndex + 1, sectionLines, '', patchContent);
        break;
      }
    }
    
    return lines.join('\n');
  }

  private patchBlock(content: string, blockId: string, operation: string, patchContent: string): string {
    const lines = content.split('\n');
    let blockLineIndex = -1;
    
    // Find the block by ID (blocks end with ^blockId)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim().endsWith(`^${blockId}`)) {
        blockLineIndex = i;
        break;
      }
    }
    
    if (blockLineIndex === -1) {
      throw new Error(`Block not found: ^${blockId}`);
    }
    
    // Apply the operation
    switch (operation) {
      case 'append':
        lines[blockLineIndex] = lines[blockLineIndex].replace(`^${blockId}`, () => `${patchContent} ^${blockId}`);
        break;
      case 'prepend': {
        const blockContent = lines[blockLineIndex].replace(`^${blockId}`, '').trim();
        lines[blockLineIndex] = `${patchContent} ${blockContent} ^${blockId}`;
        break;
      }
      case 'replace':
        lines[blockLineIndex] = `${patchContent} ^${blockId}`;
        break;
    }
    
    return lines.join('\n');
  }

  private patchFrontmatter(content: string, field: string, operation: string, patchContent: string): string {
    const lines = content.split('\n');

    // Frontmatter exists only when the first line is '---'. A '---' further
    // down is a horizontal rule in the body, not a frontmatter boundary.
    const frontmatterStart = lines[0].trim() === '---' ? 0 : -1;
    let frontmatterEnd = -1;
    if (frontmatterStart === 0) {
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim() === '---') {
          frontmatterEnd = i;
          break;
        }
      }
      if (frontmatterEnd === -1) {
        throw new Error("Frontmatter opened with '---' on the first line is never closed; add the closing '---' line before patching it.");
      }
    }

    // If no frontmatter exists, create it
    if (frontmatterStart === -1) {
      lines.unshift('---', `${field}: ${patchContent}`, '---', '');
      return lines.join('\n');
    }
    
    // Find the field in frontmatter
    let fieldLineIndex = -1;
    for (let i = frontmatterStart + 1; i < frontmatterEnd; i++) {
      if (lines[i].startsWith(`${field}:`)) {
        fieldLineIndex = i;
        break;
      }
    }
    
    // A list, map or text block goes on below the field's own line
    let fieldEnd = fieldLineIndex + 1;
    if (fieldLineIndex !== -1) {
      for (let i = fieldEnd; i < frontmatterEnd && /^(\s|-\s|$)/.test(lines[i]); i++) {
        if (lines[i].trim() !== '') fieldEnd = i + 1;
      }
    }

    if (fieldEnd > fieldLineIndex + 1 && operation !== 'replace') {
      const listItem = /^(\s*)-\s/.exec(lines[fieldLineIndex + 1]);
      if (!listItem) {
        throw new Error(`Frontmatter field '${field}' is not a list or a single line; use operation='replace' to change it.`);
      }
      const items = patchContent.split('\n')
        .map(item => item.trim().replace(/^-\s+/, ''))
        .filter(item => item !== '')
        .map(item => `${listItem[1]}- ${item}`);
      lines.splice(operation === 'append' ? fieldEnd : fieldLineIndex + 1, 0, ...items);
      return lines.join('\n');
    }

    switch (operation) {
      case 'append':
        if (fieldLineIndex !== -1) {
          const currentValue = lines[fieldLineIndex].substring(field.length + 1).trim();
          lines[fieldLineIndex] = `${field}: ${currentValue} ${patchContent}`;
        } else {
          lines.splice(frontmatterEnd, 0, `${field}: ${patchContent}`);
        }
        break;
      case 'prepend':
        if (fieldLineIndex !== -1) {
          const currentValue = lines[fieldLineIndex].substring(field.length + 1).trim();
          lines[fieldLineIndex] = `${field}: ${patchContent} ${currentValue}`;
        } else {
          lines.splice(frontmatterEnd, 0, `${field}: ${patchContent}`);
        }
        break;
      case 'replace':
        if (fieldLineIndex !== -1) {
          lines.splice(fieldLineIndex, fieldEnd - fieldLineIndex, `${field}: ${patchContent}`);
        } else {
          lines.splice(frontmatterEnd, 0, `${field}: ${patchContent}`);
        }
        break;
    }
    
    return lines.join('\n');
  }

  /**
   * Check if a file is readable as text (not binary)
   */
  private isTextFile(file: TFile): boolean {
    const textExtensions = new Set([
      'md', 'txt', 'json', 'js', 'ts', 'css', 'html', 'xml', 'yaml', 'yml',
      'csv', 'log', 'py', 'java', 'cpp', 'c', 'h', 'php', 'rb', 'go', 'rs',
      'sql', 'sh', 'bat', 'ps1', 'ini', 'conf', 'config', 'env'
    ]);
    return textExtensions.has(file.extension.toLowerCase());
  }

  // Search operations

  async searchPaginated(
    query: string,
    page: number = 1,
    pageSize: number = 10,
    strategy: 'filename' | 'content' | 'combined' = 'combined',
    includeContent: boolean = true,
    options?: { ranked?: boolean; includeSnippets?: boolean; snippetLength?: number }
  ): Promise<{
    query: string;
    page: number;
    pageSize: number;
    totalResults: number;
    totalPages: number;
    results: SearchResult[];
    method: string;
    truncated?: boolean;
    originalCount?: number;
    message?: string;
    workflow?: {
      message: string;
      suggested_next: Array<{
        description: string;
        command: string;
        reason: string;
      }>;
    };
  }> {
    // Validate search query
    const validationResult = this.validator.validate('search.query', { query });
    if (!validationResult.valid) {
      throw new ValidationException(
        validationResult.errors || [],
        `Validation failed for search: ${validationResult.errors?.map(e => e.message).join(', ')}`
      );
    }

    // Delegate to SearchFacade for all search operations
    const facadeResponse = await this.searchFacade.searchPaginated(query, {
      page,
      pageSize,
      strategy: strategy as 'filename' | 'content' | 'combined' | 'auto',
      includeSnippets: options?.includeSnippets ?? includeContent,
      snippetLength: options?.snippetLength,
      ranked: options?.ranked
    });

    // Apply ignore filtering to results (security concern)
    const filteredResults = this.ignoreManager
      ? facadeResponse.results.filter(r => !this.ignoreManager!.isExcluded(r.path))
      : facadeResponse.results;

    // Convert to SearchResult format and build response
    const response: {
      query: string;
      page: number;
      pageSize: number;
      totalResults: number;
      totalPages: number;
      results: SearchResult[];
      method: string;
      workflow?: {
        message: string;
        suggested_next: Array<{
          description: string;
          command: string;
          reason: string;
        }>;
      };
    } = {
      query: facadeResponse.query,
      page: facadeResponse.page,
      pageSize: facadeResponse.pageSize,
      totalResults: facadeResponse.totalResults,
      totalPages: facadeResponse.totalPages,
      results: filteredResults.map(r => ({
        path: r.path,
        title: r.title,
        score: r.score,
        snippet: r.snippet,
        metadata: r.metadata
      })),
      method: facadeResponse.method
    };

    Debug.log(`Search found ${response.totalResults} results for query: ${query}`);
    if (response.results.length > 0) {
      Debug.log('First few results:', response.results.slice(0, 3).map(r => ({ path: r.path, score: r.score })));
    }

    // Add workflow hints if results were found
    if (response.results.length > 0) {
      const suggestions = [
        {
          description: 'View a specific file',
          command: 'view:file',
          reason: 'To see the full content of a file'
        },
        {
          description: 'Read file fragments',
          command: 'vault:fragments',
          reason: 'To get relevant excerpts from large files'
        },
        {
          description: 'Edit a file',
          command: 'edit:window',
          reason: 'To modify content in text files'
        }
      ];

      // Add pagination suggestion only for first few pages
      if (response.page < response.totalPages && response.page <= 3) {
        suggestions.push({
          description: 'Get next page of results',
          command: 'vault:search',
          reason: `View page ${response.page + 1} of ${response.totalPages} (use page: ${response.page + 1})`
        });
      }

      response.workflow = {
        message: `Found ${response.totalResults} results${response.totalPages > 1 ? ` (page ${response.page} of ${response.totalPages})` : ''}. You can read, view, or edit these files.`,
        suggested_next: suggestions
      };
    }

    return response;
  }

  // Obsidian integration
  async openFile(path: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof TFile)) {
      throw new Error(`File not found: ${path}`);
    }

    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
    return { success: true };
  }

  getCommands(): Command[] {
    return listCommands(this.app);
  }

  /**
   * Run an Obsidian command by id — the `system.execute` action (ADR-204).
   *
   * Enforcement order: the tool layer refuses unless the user opted in to
   * system.execute; SecureObsidianAPI's override validates OperationType.EXECUTE
   * (denied in readOnly and safeMode); this method then refuses any id not on
   * `commandExecutionAllowlist` before touching executeCommandById. The
   * allowlist is read on every call, and a missing plugin reference allows
   * nothing.
   *
   * Dispatch is not completion. Dialogs open before dispatch are noted, and a
   * new one present after a short settle is reported as
   * `awaitingUserInteraction`. A detected dialog is only reported: confirming
   * or dismissing a dialog the agent cannot read could confirm a destructive
   * action.
   *
   * The Notice is raised once Obsidian has run the command, so it never claims
   * a run that did not happen.
   *
   * @throws SecurityError with code COMMAND_NOT_ALLOWED when the id is not on
   *   the allowlist. Nothing runs.
   * @throws Error with code COMMAND_FAILED when the command's callback throws.
   *   The callback belongs to whichever plugin registered the command, so its
   *   message can carry anything (paths, file contents); it goes to the local
   *   log only, and the caller gets a fixed message.
   */
  async executeCommand(commandId: string): Promise<CommandExecutionResult> {
    const settings = this.plugin?.settings;
    if (!normalizeAllowlist(settings?.commandExecutionAllowlist).includes(commandId)) {
      throw new SecurityError(
        `Command '${commandId}' is not on the command allowlist. Only the user can add it, in the plugin's settings.`,
        'COMMAND_NOT_ALLOWED'
      );
    }

    const registry = commandRegistry(this.app);
    const notify = () => {
      if (settings?.notifyOnCommandExecution === false) return;
      const name = registry?.commands?.[commandId]?.name ?? commandId;
      new Notice(`An agent ran the command "${name}".`);
    };

    const before = this.openDialogs();
    let success: boolean;
    try {
      success = registry?.executeCommandById?.(commandId) === true;
    } catch (error) {
      Debug.error(`Command '${commandId}' threw:`, error);
      notify();
      throw Object.assign(new Error('The command threw an error.'), { code: 'COMMAND_FAILED' });
    }
    if (!success) {
      return {
        success: false,
        commandId,
        awaitingUserInteraction: false,
        warning: 'Obsidian did not run the command. It is not registered, or it is not available right now (for example, an editor command with no note open).'
      };
    }

    notify();
    await new Promise<void>(resolve => window.setTimeout(resolve, COMMAND_SETTLE_MS));
    const appeared = [...this.openDialogs()].some(el => !before.has(el));
    return appeared
      ? {
          success: true,
          commandId,
          awaitingUserInteraction: true,
          warning: 'The command opened a dialog that is waiting for the user. It has not finished, and the plugin does not answer dialogs.'
        }
      : { success: true, commandId, awaitingUserInteraction: false };
  }

  /** Dialogs open right now. Empty where there is no DOM. */
  private openDialogs(): Set<Element> {
    if (typeof activeDocument === 'undefined') return new Set();
    return new Set(Array.from(activeDocument.querySelectorAll(DIALOG_SELECTOR)));
  }

  // Helper methods
  private async ensureDirectoryExists(dirPath: string) {
    const parts = dirPath.split('/').filter(part => part);
    let currentPath = '';
    
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(currentPath)) {
        await this.createFolderWithRetry(currentPath);
      }
    }
  }

  private async createFolderWithRetry(folderPath: string): Promise<void> {
    await this.withVaultRetry(
      async () => {
        await this.app.vault.createFolder(folderPath);
      },
      'folder creation',
      300 // Base delay for folder operations
    );
  }

  /**
   * Universal retry mechanism for Vault operations that may conflict with sync processes
   * Handles iCloud Drive, OneDrive, Dropbox, and other sync service timing issues
   * 
   * @param operation - Async function to execute with retry logic
   * @param operationType - Human-readable description for logging
   * @param baseDelayMs - Base delay in milliseconds (exponentially increased per retry)
   * @param maxRetries - Maximum number of retry attempts
   * @returns Result of the operation
   */
  private async withVaultRetry<T>(
    operation: () => Promise<T>,
    operationType: string,
    baseDelayMs: number = 500,
    maxRetries: number = 3
  ): Promise<T> {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error: unknown) {
        // Check if this is a sync-related conflict error
        const errorMessage = error instanceof Error ? error.message : String(error);
        const isSyncConflictError = errorMessage && (
          errorMessage.includes('already exists') ||
          errorMessage.includes('file exists') ||
          errorMessage.includes('folder exists') ||
          errorMessage.includes('EEXIST') ||
          errorMessage.includes('ENOENT') || // File disappeared during sync
          errorMessage.includes('EBUSY') ||  // File locked by sync process
          errorMessage.includes('EPERM')     // Permission denied during sync
        );

        if (isSyncConflictError && attempt < maxRetries - 1) {
          // Exponential backoff: allow time for sync processes to stabilize
          const delay = Math.pow(2, attempt) * baseDelayMs;
          Debug.log(`${operationType} failed (attempt ${attempt + 1}/${maxRetries}), retrying in ${delay}ms... Error: ${errorMessage}`);
          // Backoff delay; window is aliased to globalThis in the Jest node env.
          await new Promise(resolve => window.setTimeout(resolve, delay));
          continue;
        }

        // If it's the final attempt or not a sync-related error, re-throw
        throw error;
      }
    }

    // This should never be reached due to the loop logic, but TypeScript needs it
    throw new Error(`Failed ${operationType} after ${maxRetries} attempts`);
  }

  // ============================================
  // Bases API Methods
  // ============================================

  /**
   * List all bases in the vault
   */
  async listBases(): Promise<Array<{ path: string; name: string; views: string[] }>> {
    return await this.basesAPI.listBases();
  }

  /**
   * Read a base configuration
   */
  async readBase(path: string): Promise<BaseYAML> {
    return await this.basesAPI.readBase(path);
  }

  /**
   * Create a new base
   */
  async createBase(path: string, config: BaseYAML): Promise<void> {
    return await this.basesAPI.createBase(path, config);
  }

  /**
   * Query a base with optional view
   */
  async queryBase(path: string, viewName?: string): Promise<BasesQueryResult> {
    return await this.basesAPI.queryBase(path, viewName);
  }

  /**
   * Export base data
   */
  async exportBase(path: string, format: 'csv' | 'json' | 'markdown', viewName?: string): Promise<string> {
    return await this.basesAPI.exportBase(path, format, viewName);
  }

}