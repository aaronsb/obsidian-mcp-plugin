import { App } from 'obsidian';
import { ObsidianAPI, PatchParams } from '../utils/obsidian-api';
import {
	VaultSecurityManager,
	OperationType,
	SecuritySettings,
	SecurityLogEntry
} from './vault-security-manager';
import { MCPIgnoreManager } from './mcp-ignore-manager';
import { SecurityError } from './path-validator';
import { ObsidianConfig, ObsidianFile, ObsidianFileResponse } from '../types/obsidian';
import { BaseYAML } from '../types/bases-yaml';
import { Debug } from '../utils/debug';

export interface ActiveFileMetadata {
	name: string;
	path: string;
	basename: string;
	extension: string;
}

export interface VaultFileCounts {
	total: number;
	markdown: number;
	attachments: number;
}

/** Minimal plugin interface for security-relevant properties.
 * Includes ObsidianAPIPluginRef fields so the same object can be passed to the base class. */
interface SecurePluginRef {
	settings?: {
		security?: Partial<SecuritySettings>;
		validation?: Partial<import('../validation/input-validator').ValidationConfig>;
		httpPort?: number;
		readOnlyMode?: boolean;
	};
	ignoreManager?: MCPIgnoreManager;
	mcpServer?: { isServerRunning(): boolean; getConnectionCount(): number };
	manifest?: { dir?: string };
}

/**
 * Secure wrapper for ObsidianAPI that enforces path validation and operation permissions
 * This class intercepts all file operations and validates them through the security manager
 */
export class SecureObsidianAPI extends ObsidianAPI {
	private security: VaultSecurityManager;

	constructor(app: App, config?: ObsidianConfig, plugin?: SecurePluginRef, securitySettings?: Partial<SecuritySettings>) {
		super(app, config, plugin);

		// Initialize security manager with provided or default settings
		const settings: Partial<SecuritySettings> = securitySettings || plugin?.settings?.security || {};
		const ignoreManager: MCPIgnoreManager | undefined = plugin?.ignoreManager;

		// Read-only is read live off the plugin settings, not captured here
		// (ADR-108). Reading `plugin.settings.readOnlyMode` inside the closure
		// rather than dereferencing it now is what makes the toggle take effect
		// without a server restart — and it survives loadSettings() replacing the
		// settings object wholesale, which main.ts does.
		//
		// Without a plugin ref there is no setting to read, so read-only CANNOT be
		// enforced on this instance. Every production call site passes one; a
		// future one that forgets would silently lose read-only, so say so loudly
		// rather than leaving it to be discovered.
		const isReadOnly = plugin
			? (): boolean => plugin.settings?.readOnlyMode === true
			: undefined;
		if (!plugin) {
			Debug.error(
				'⚠️ SecureObsidianAPI built without a plugin reference: read-only mode ' +
				'cannot be enforced on this instance. Path validation still applies.'
			);
		}

		this.security = new VaultSecurityManager(app, settings, ignoreManager, isReadOnly);
		
		Debug.log('🔐 SecureObsidianAPI initialized with security settings:', this.security.getSettings());
		Debug.log('🔐 SecureObsidianAPI has ignoreManager:', !!ignoreManager);
	}

	// File Operations - READ

	async getFile(path: string): Promise<ObsidianFileResponse> {
		const validated = await this.security.validateOperation({
			type: OperationType.READ,
			path: path,
			context: { method: 'getFile' }
		});
		
		return super.getFile(validated.path!);
	}

	async listFiles(directory?: string): Promise<string[]> {
		const validated = await this.security.validateOperation({
			type: OperationType.READ,
			path: directory || '.',
			context: { method: 'listFiles' }
		});

		// Use validated path if directory was provided, undefined for vault root
		const listPath = !validated.path || validated.path === '.' ? undefined : validated.path;
		return super.listFiles(listPath);
	}

	async listFilesPaginated(directory?: string, page: number = 1, pageSize: number = 20, recursive: boolean = false): ReturnType<ObsidianAPI['listFilesPaginated']> {
		const validated = await this.security.validateOperation({
			type: OperationType.READ,
			path: directory || '.',
			context: { method: 'listFilesPaginated', page, pageSize, recursive }
		});

		// Use validated path if directory was provided, undefined for vault root
		const listPath = !validated.path || validated.path === '.' ? undefined : validated.path;
		return super.listFilesPaginated(listPath, page, pageSize, recursive);
	}

	/**
	 * view.active. The active file is checked as a vault.read of its path
	 * would be, so an excluded note or a config-directory file open in the
	 * editor is refused rather than returned.
	 */
	async getActiveFile(): Promise<ObsidianFile> {
		await this.validateActiveFile(OperationType.READ, 'getActiveFile');
		return super.getActiveFile();
	}

	/**
	 * Active file metadata (name, path, basename, extension) for resources such
	 * as `obsidian://vault-info`. Applies the same READ path validation as
	 * `getActiveFile()` without reading file contents from disk, and returns
	 * the metadata snapshotted prior to validation.
	 */
	async getActiveFileMetadata(): Promise<ActiveFileMetadata | null> {
		return this.validateActiveFile(OperationType.READ, 'getActiveFileMetadata');
	}

	/**
	 * Vault file counts for `obsidian://vault-info`, excluding `.mcpignore`d
	 * paths, `blockedPaths`, the config directory, and paths outside any
	 * configured allowlist/sandbox, so counts match what the client is shown.
	 */
	getVaultFileCounts(): VaultFileCounts {
		const visibleFiles = this.getApp().vault
			.getFiles()
			.filter(file => this.security.isPathReadable(file.path));
		const markdown = visibleFiles.filter(file => file.extension?.toLowerCase() === 'md').length;
		return {
			total: visibleFiles.length,
			markdown,
			attachments: visibleFiles.length - markdown
		};
	}

	/**
	 * Validate the file open in the editor as `type` on its path.
	 *
	 * An active-file operation takes no path argument, but it acts on a real
	 * file, and an agent can choose which one with view.open_in_obsidian. So the
	 * active file's path goes through the same checks a path argument would:
	 * .mcpignore exclusion (PATH_BLOCKED), `readonly:` for non-reads
	 * (PATH_READ_ONLY), and the config directory (CONFIG_DIR_PROTECTED). With
	 * no active file only the permission is checked, and the base method
	 * reports "No active file".
	 *
	 * The base method looks the active file up again. If a different file is
	 * active by then — or the active `TFile`'s path was mutated in place during
	 * validation — the call is refused rather than letting the check apply to
	 * one file and the operation to another.
	 */
	private async validateActiveFile(type: OperationType, method: string, context: Record<string, unknown> = {}): Promise<ActiveFileMetadata | null> {
		const activeFile = this.getApp().workspace?.getActiveFile?.() ?? null;
		const before = activeFile?.path;
		const snapshot: ActiveFileMetadata | null = activeFile
			? {
				name: activeFile.name,
				path: activeFile.path,
				basename: activeFile.basename,
				extension: activeFile.extension
			}
			: null;
		try {
			await this.security.validateOperation({
				type,
				...(before !== undefined ? { path: before } : {}),
				context: { method, ...context }
			});
		} catch (error) {
			// The agent gave no path, so the refusal must not tell it which file is open.
			if (error instanceof SecurityError && before !== undefined && error.message.includes(before)) {
				throw new SecurityError('The path rules do not allow this for the active file', error.code);
			}
			throw error;
		}
		const after = this.getApp().workspace?.getActiveFile?.()?.path;
		if (after !== before || (activeFile && activeFile.path !== before)) {
			throw new SecurityError(
				`The active file changed while '${method}' was being checked; nothing was done`,
				'ACTIVE_FILE_CHANGED'
			);
		}
		return snapshot;
	}

	// Note: searchSimple doesn't exist in base ObsidianAPI
	// Use searchPaginated instead

	// File Operations - CREATE

	async createFile(path: string, content: string): ReturnType<ObsidianAPI['createFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.CREATE,
			path: path,
			context: { method: 'createFile', contentSize: content.length }
		});
		
		return super.createFile(validated.path!, content);
	}

	// Note: createFolder doesn't exist in base ObsidianAPI
	// Folders are created automatically when creating files

	// File Operations - UPDATE

	async updateFile(path: string, content: string): ReturnType<ObsidianAPI['updateFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.UPDATE,
			path: path,
			context: { method: 'updateFile', contentSize: content.length }
		});
		
		return super.updateFile(validated.path!, content);
	}

	async appendToFile(path: string, content: string): ReturnType<ObsidianAPI['appendToFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.UPDATE,
			path: path,
			context: { method: 'appendToFile', contentSize: content.length }
		});
		
		return super.appendToFile(validated.path!, content);
	}

	async patchVaultFile(path: string, params: PatchParams): ReturnType<ObsidianAPI['patchVaultFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.UPDATE,
			path: path,
			context: { method: 'patchVaultFile', params }
		});
		
		return super.patchVaultFile(validated.path!, params);
	}

	// File Operations - DELETE

	async deleteFile(path: string): ReturnType<ObsidianAPI['deleteFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.DELETE,
			path: path,
			context: { method: 'deleteFile' }
		});
		
		return super.deleteFile(validated.path!);
	}

	// File Operations - MOVE / RENAME

	/**
	 * Validates BOTH source and destination before a move/rename.
	 *
	 * validateOperation already understands targetPath, so the destination goes
	 * through the same path validator as the source (and the blocked-path check,
	 * which is why .mcpignore protection now covers move destinations too).
	 * Before this override the router called app.fileManager.renameFile directly
	 * and a `../` destination relocated files outside the vault root.
	 *
	 * Charged as RENAME so permissions.rename is real config rather than dead —
	 * moveFile below charges the same Obsidian primitive against permissions.move.
	 */
	async renameFile(path: string, newPath: string): ReturnType<ObsidianAPI['renameFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.RENAME,
			path: path,
			targetPath: newPath,
			context: { method: 'renameFile' }
		});

		return super.renameFile(validated.path!, validated.targetPath!);
	}

	async moveFile(path: string, newPath: string): ReturnType<ObsidianAPI['moveFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.MOVE,
			path: path,
			targetPath: newPath,
			context: { method: 'moveFile' }
		});

		return super.moveFile(validated.path!, validated.targetPath!);
	}

	/**
	 * The command palette contains mutators ("Delete current file", "Move file
	 * to…"), so an unwrapped executeCommand is a write path around the layer.
	 * Reached from `system.execute` (ADR-204), where this is the permission
	 * gate: EXECUTE is denied in readOnly and safeMode. The allowlist in the
	 * base method runs only after this passes.
	 *
	 * Goes through validateOperation like every other write, rather than a
	 * separate synchronous permission check: one gate function, and no entry
	 * point that silently cannot validate a path.
	 *
	 * A command acts inside Obsidian, usually on the active file, which the
	 * agent may have opened itself (view.open_in_obsidian is a READ). So the
	 * active file is validated as this operation's path: an excluded note
	 * refuses with PATH_BLOCKED and a `readonly:` note with PATH_READ_ONLY.
	 * That is the only file the plugin can check; what else a command touches
	 * is up to the command.
	 */
	async executeCommand(commandId: string): ReturnType<ObsidianAPI['executeCommand']> {
		await this.validateActiveFile(OperationType.EXECUTE, 'executeCommand', { commandId });
		return super.executeCommand(commandId);
	}

	// Note: These methods don't exist in base ObsidianAPI:
	// - trash(), copyFile()
	// They would need to be implemented in the base class first

	// Bases

	canRead(path: string): boolean {
		return path === '/' || this.security.isPathReadable(path);
	}

	hasPathRules(): boolean {
		return super.hasPathRules() || this.security.hasPathSettings();
	}

	// Bases. The base file is checked here; canRead() filters the notes it matches.

	private async validateBaseRead(path: string, method: string): Promise<string> {
		const validated = await this.security.validateOperation({
			type: OperationType.READ,
			path,
			context: { method }
		});
		return validated.path!;
	}

	async readBase(path: string): ReturnType<ObsidianAPI['readBase']> {
		return super.readBase(await this.validateBaseRead(path, 'readBase'));
	}

	async queryBase(path: string, viewName?: string): ReturnType<ObsidianAPI['queryBase']> {
		return super.queryBase(await this.validateBaseRead(path, 'queryBase'), viewName);
	}

	async exportBase(path: string, format: 'csv' | 'json' | 'markdown', viewName?: string): Promise<string> {
		return super.exportBase(await this.validateBaseRead(path, 'exportBase'), format, viewName);
	}

	/**
	 * Routes base creation through the security layer.
	 *
	 * createBase writes with app.vault.create() and was the one write in the
	 * plugin that reached the vault without passing through here, so neither the
	 * read-only permission check nor path validation applied. A `../` path
	 * created files outside the vault root.
	 */
	async createBase(path: string, config: BaseYAML): Promise<void> {
		const validated = await this.security.validateOperation({
			type: OperationType.CREATE,
			path: path,
			context: { method: 'createBase' }
		});

		return super.createBase(validated.path!, config);
	}

	// Active-file writes
	//
	// Not currently reachable from the tool surface, but they write via
	// app.vault.modify / fileManager.trashFile, so each validates the active
	// file's path with its own operation type, ready for its first caller.
	// patchActiveFile needs no override: it delegates to the wrapped
	// patchVaultFile with the active file's path.

	async updateActiveFile(content: string): ReturnType<ObsidianAPI['updateActiveFile']> {
		await this.validateActiveFile(OperationType.UPDATE, 'updateActiveFile', { contentSize: content.length });
		return super.updateActiveFile(content);
	}

	async appendToActiveFile(content: string): ReturnType<ObsidianAPI['appendToActiveFile']> {
		await this.validateActiveFile(OperationType.UPDATE, 'appendToActiveFile', { contentSize: content.length });
		return super.appendToActiveFile(content);
	}

	async deleteActiveFile(): ReturnType<ObsidianAPI['deleteActiveFile']> {
		await this.validateActiveFile(OperationType.DELETE, 'deleteActiveFile');
		return super.deleteActiveFile();
	}

	// File Operations - OPEN

	/**
	 * Charged as READ, not EXECUTE.
	 *
	 * Opening a note changes nothing in the vault — it asks Obsidian to show a
	 * document the caller is already allowed to read, so read-only has no reason
	 * to deny it. EXECUTE originally meant exactly this method, but it now also
	 * covers executeCommand, which can reach destructive commands ("Delete current
	 * file"). Sharing one permission between the two would force a choice between
	 * blocking a harmless open and permitting arbitrary commands under read-only.
	 * Splitting them keeps executeCommand denied while `view.open_in_obsidian`
	 * keeps working.
	 *
	 * Path validation still applies, so this cannot be used to probe outside the
	 * vault or to open an .mcpignore-excluded file.
	 */
	async openFile(path: string): ReturnType<ObsidianAPI['openFile']> {
		const validated = await this.security.validateOperation({
			type: OperationType.READ,
			path: path,
			context: { method: 'openFile' }
		});

		return super.openFile(validated.path!);
	}

	// Note: These methods don't exist in base ObsidianAPI:
	// - combineMergeFiles(), splitFile()
	// They would need to be implemented in the base class first

	// Security Management Methods

	/**
	 * Updates security settings
	 */
	updateSecuritySettings(settings: Partial<SecuritySettings>): void {
		this.security.updateSettings(settings);
		Debug.log('🔐 Security settings updated');
	}

	/**
	 * Gets current security settings
	 */
	getSecuritySettings(): SecuritySettings {
		return this.security.getSettings();
	}

	/**
	 * Gets security audit log
	 */
	getSecurityAuditLog(): SecurityLogEntry[] {
		return this.security.getAuditLog();
	}

	/**
	 * Clears security audit log
	 */
	clearSecurityAuditLog(): void {
		this.security.clearAuditLog();
	}

	/**
	 * Apply security preset
	 */
	applySecurityPreset(preset: 'readOnly' | 'safeMode' | 'fullAccess'): void {
		const presetSettings = VaultSecurityManager.presets[preset]();
		this.security.updateSettings(presetSettings);
		Debug.log(`🔐 Applied security preset: ${preset}`);
	}
}