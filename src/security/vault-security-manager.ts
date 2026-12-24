import { App } from 'obsidian';
import { SecurePathValidator, SecurityError, ValidatedPath, isExternalPath } from './path-validator';
import { Debug } from '../utils/debug';
import { MCPIgnoreManager } from './mcp-ignore-manager';

/**
 * Operation types matching CRUD + special operations
 */
export enum OperationType {
	// CRUD operations
	READ = 'read',        // R - getFile, listFiles, fragments
	CREATE = 'create',    // C - createFile
	UPDATE = 'update',    // U - updateFile, appendToFile, patchFile  
	DELETE = 'delete',    // D - deleteFile
	
	// Special operations
	MOVE = 'move',        // moveFile
	RENAME = 'rename',    // renameFile
	COPY = 'copy',        // copyFile
	// Running an Obsidian command by id. Originally meant openFile, which is now
	// charged as READ: opening a note mutates nothing, while the command palette
	// reaches destructive commands, so they cannot share one permission.
	EXECUTE = 'execute'
}

/**
 * Security settings interface
 */
export interface SecuritySettings {
	// Path validation
	pathValidation: 'strict' | 'moderate' | 'disabled';
	allowedPaths?: string[];  // Whitelist specific paths/patterns
	blockedPaths?: string[];  // Blacklist specific paths/patterns
	
	// Operation permissions (addresses issue #15)
	permissions: {
		read: boolean;      // R in CRUD
		create: boolean;    // C in CRUD  
		update: boolean;    // U in CRUD
		delete: boolean;    // D in CRUD
		move: boolean;      // Special operations
		rename: boolean;
		execute: boolean;   // Running Obsidian commands (system.execute, ADR-204)
	};
	
	// Advanced options
	logSecurityEvents: boolean;
	notifyOnBlocked: boolean;
	rateLimitEnabled?: boolean;
	sandboxMode?: string; // Restrict to specific folder
}

/**
 * Default security settings - secure by default
 */
export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
	pathValidation: 'strict',
	permissions: {
		read: true,
		create: true,
		update: true,
		delete: true,
		move: true,
		rename: true,
		execute: true
	},
	logSecurityEvents: true,
	notifyOnBlocked: true
};

/**
 * Vault operation descriptor
 */
export interface VaultOperation {
	type: OperationType;
	path?: string;
	targetPath?: string; // For move/rename operations
	context?: {
		method?: string;
		contentSize?: number;
		[key: string]: unknown;
	};
}

/**
 * Validated operation result
 */
export interface ValidatedOperation extends VaultOperation {
	path?: ValidatedPath;
	targetPath?: ValidatedPath;
	validatedAt: number;
}

/**
 * Security audit log entry
 */
export interface SecurityLogEntry {
	timestamp: number;
	operation: VaultOperation;
	result: 'allowed' | 'blocked';
	reason?: string;
	error?: string;
}

/**
 * Central security manager for vault operations
 * Handles both path validation and operation permissions
 */
export class VaultSecurityManager {
	private validator: SecurePathValidator;
	private settings: SecuritySettings;
	private auditLog: SecurityLogEntry[] = [];
	private readonly maxLogEntries = 1000;
	private ignoreManager?: MCPIgnoreManager;
	private isReadOnly?: () => boolean;
	private readonly configDir: string;

	/**
	 * @param isReadOnly - Live read-only predicate, consulted per call (ADR-108).
	 *   Passed as a function rather than a boolean on purpose: the settings
	 *   snapshot taken at construction is what let read-only go stale, blocking
	 *   `vault` writes via the tool layer while `edit` writes kept working
	 *   through a permissive security layer until the next server restart.
	 *   Session-scoped API instances are closure-captured with no registry to
	 *   push updates to, so pulling from one live source is the only design that
	 *   cannot miss an instance.
	 */
	constructor(
		app: App,
		settings: Partial<SecuritySettings> = {},
		ignoreManager?: MCPIgnoreManager,
		isReadOnly?: () => boolean
	) {
		this.validator = new SecurePathValidator(app);
		// Obsidian's config directory, which the user can rename. Without it no
		// path can be shown to be outside it, so refuse to build, as the path
		// validator does without a vault base directory.
		const configDir = app.vault?.configDir;
		if (!configDir) {
			throw new Error('Could not determine Obsidian\'s config directory');
		}
		this.configDir = configDir;
		this.settings = { ...DEFAULT_SECURITY_SETTINGS, ...settings };
		this.ignoreManager = ignoreManager;
		this.isReadOnly = isReadOnly;
		Debug.log(`VaultSecurityManager initialized with ignoreManager: ${!!ignoreManager}`);
	}

	/**
	 * Single entry point for ALL vault operations
	 * Validates both permissions and paths
	 */
	async validateOperation(operation: VaultOperation): Promise<ValidatedOperation> {
		await Promise.resolve(); // Ensure async behavior for callers that expect rejected promises on throw
		Debug.log(`🔐 VaultSecurityManager.validateOperation called for: ${operation.type} on "${operation.path}"`);
		try {
			// Step 1: Check if security is enabled
			if (this.settings.pathValidation === 'disabled') {
				// Still check permissions even if path validation is disabled
				if (!this.isOperationAllowed(operation.type)) {
					throw new SecurityError(
						`Operation '${operation.type}' is not permitted`,
						'PERMISSION_DENIED'
					);
				}

				// Disabling path validation never opens the config directory or the
				// rest of the disk.
				this.assertInsideVault(operation);
				this.assertOutsideConfigDir(operation);

				// Paths pass through unvalidated — that is what 'disabled' means.
				// The spread already carries path and targetPath; two `if
				// (operation.path)` re-assignments used to sit here writing the same
				// values back. They were pure no-ops, but read as the presence
				// semantics the strict branch below now uses, which made this look
				// like a spot someone forgot to update. A false parallel is worse
				// than none.
				const result = {
					...operation,
					validatedAt: Date.now()
				};

				return result as ValidatedOperation;
			}

			// Step 2: Check operation permission
			if (!this.isOperationAllowed(operation.type)) {
				this.logSecurityEvent(operation, 'blocked', 'PERMISSION_DENIED');
				throw new SecurityError(
					`Operation '${operation.type}' is not permitted in current security mode`,
					'PERMISSION_DENIED'
				);
			}

			this.assertOutsideConfigDir(operation);

			// Step 3: Validate paths if present
			let validatedPath: ValidatedPath | undefined;
			let validatedTargetPath: ValidatedPath | undefined;

			// Presence, not truthiness: '' is a path the caller supplied and must be
			// validated (and rejected), not silently treated as "no path given".
			// Operations with genuinely no path — the active-file writes — pass
			// undefined and still skip path validation while keeping the permission
			// check above.
			if (operation.path !== undefined && operation.path !== null) {
				// Normalize first. The rules below compare text, so they must see
				// the path that will be used: './private/a.md' is 'private/a.md'.
				validatedPath = this.validator.validatePath(operation.path) as ValidatedPath;

				// Check if path is in blocked list
				if (this.isPathBlocked(validatedPath)) {
					this.logSecurityEvent(operation, 'blocked', 'PATH_BLOCKED');
					throw new SecurityError(
						`Access to path '${operation.path}' is blocked`,
						'PATH_BLOCKED'
					);
				}

				// Check if validated path is in allowed list (if specified)
				if (!this.isPathAllowed(validatedPath)) {
					this.logSecurityEvent(operation, 'blocked', 'PATH_NOT_ALLOWED');
					throw new SecurityError(
						`Access to path '${validatedPath}' is not allowed`,
						'PATH_NOT_ALLOWED'
					);
				}

				// .mcpignore `readonly:` rules (#275). COPY only reads its source, so
				// it is the one non-READ operation allowed through here; its
				// destination is checked below.
				if (
					operation.type !== OperationType.READ &&
					operation.type !== OperationType.COPY &&
					this.isPathReadOnly(validatedPath)
				) {
					this.logSecurityEvent(operation, 'blocked', 'PATH_READ_ONLY');
					throw new SecurityError(
						`Path '${operation.path}' is read-only (.mcpignore readonly: rule); '${operation.type}' is not permitted`,
						'PATH_READ_ONLY'
					);
				}
			}

			// Step 4: Validate target path for move/rename operations
			// Presence, not truthiness — see the path check above. A '' destination
			// previously skipped validation entirely and reached fileManager.
			if (operation.targetPath !== undefined && operation.targetPath !== null) {
				validatedTargetPath = this.validator.validatePath(operation.targetPath) as ValidatedPath;

				if (this.isPathBlocked(validatedTargetPath)) {
					this.logSecurityEvent(operation, 'blocked', 'TARGET_PATH_BLOCKED');
					throw new SecurityError(
						`Access to target path '${operation.targetPath}' is blocked`,
						'TARGET_PATH_BLOCKED'
					);
				}

				if (!this.isPathAllowed(validatedTargetPath)) {
					this.logSecurityEvent(operation, 'blocked', 'TARGET_PATH_NOT_ALLOWED');
					throw new SecurityError(
						`Access to target path '${validatedTargetPath}' is not allowed`,
						'TARGET_PATH_NOT_ALLOWED'
					);
				}

				// A target path is always written to, whatever the operation.
				if (this.isPathReadOnly(validatedTargetPath)) {
					this.logSecurityEvent(operation, 'blocked', 'TARGET_PATH_READ_ONLY');
					throw new SecurityError(
						`Target path '${operation.targetPath}' is read-only (.mcpignore readonly: rule)`,
						'TARGET_PATH_READ_ONLY'
					);
				}
			}

			// Build the validated operation
			const validated: ValidatedOperation = {
				...operation,
				path: validatedPath,
				targetPath: validatedTargetPath,
				validatedAt: Date.now()
			};

			// Step 5: Check sandbox mode
			if (this.settings.sandboxMode) {
				this.validateSandboxPath(validated);
			}

			// Step 6: Log successful validation
			this.logSecurityEvent(validated, 'allowed');

			return validated;
		} catch (error) {
			// Log any errors that aren't already logged
			if (!(error instanceof SecurityError)) {
				const errorMessage = error instanceof Error ? error.message : String(error);
				this.logSecurityEvent(operation, 'blocked', 'UNKNOWN_ERROR', errorMessage);
			}
			throw error;
		}
	}

	/**
	 * Fast, pure in-memory check for whether a vault file path is visible to
	 * READ enumerations (such as `obsidian://vault-info` file counts).
	 *
	 * Applies the same path rules as a READ in `validateOperation`, without
	 * per-file filesystem `realpathSync` calls or audit-log writes. It does not
	 * refuse names that merely look like traversal, such as `Ideas.../a.md`, so
	 * such a note can be listed although `validateOperation` refuses its path.
	 * - Always enforces `permissions.read`, non-empty/no-null-byte input, and
	 *   config-directory protection (even when `pathValidation === 'disabled'`).
	 * - When `pathValidation !== 'disabled'`, normalizes the path, refuses it when
	 *   it leaves the vault, then enforces `.mcpignore`, `blockedPaths`, `allowedPaths`,
	 *   and `sandboxMode`.
	 */
	isPathReadable(filePath: string): boolean {
		if (!this.isOperationAllowed(OperationType.READ)) {
			return false;
		}
		if (!filePath || typeof filePath !== 'string' || filePath.trim().length === 0 || filePath.includes('\0')) {
			return false;
		}
		if (isExternalPath(filePath) || this.validator.isLexicallyInsideDir(filePath, this.configDir)) {
			return false;
		}
		if (this.settings.pathValidation !== 'disabled') {
			const normalizedPath = this.validator.normalizeIndexedPath(filePath);
			if (!normalizedPath) {
				return false;
			}
			if (this.isPathBlocked(normalizedPath, true)) {
				return false;
			}
			if (!this.isPathAllowed(normalizedPath)) {
				return false;
			}
			if (this.settings.sandboxMode && !this.isInSandbox(normalizedPath, this.settings.sandboxMode)) {
				return false;
			}
		}
		return true;
	}

	private assertInsideVault(operation: VaultOperation): void {
		for (const p of [operation.path, operation.targetPath]) {
			if (p !== undefined && p !== null && isExternalPath(p)) {
				this.logSecurityEvent(operation, 'blocked', 'ABSOLUTE_PATH');
				throw new SecurityError('Absolute paths are not allowed', 'ABSOLUTE_PATH');
			}
		}
	}

	/**
	 * Refuses any operation whose path or target is in Obsidian's config
	 * directory. It holds every plugin's settings, this plugin's included: an
	 * agent that could write `<configDir>/plugins/<id>/data.json` could switch on
	 * system.execute and fill its allowlist for the next load, and an agent that
	 * could create files under `<configDir>/plugins/` could install a plugin.
	 * Reads are refused too; nothing an agent needs lives there, and plugin
	 * settings can hold credentials.
	 */
	private assertOutsideConfigDir(operation: VaultOperation): void {
		for (const p of [operation.path, operation.targetPath]) {
			if (p !== undefined && p !== null && this.validator.isInsideDir(p, this.configDir)) {
				this.logSecurityEvent(operation, 'blocked', 'CONFIG_DIR_PROTECTED');
				throw new SecurityError(
					`'${p}' is in Obsidian's config directory (${this.configDir}), which agents cannot read or change`,
					'CONFIG_DIR_PROTECTED'
				);
			}
		}
	}

	/**
	 * Checks if an operation type is allowed
	 */
	private isOperationAllowed(type: OperationType): boolean {
		// Live read-only check, ahead of the snapshot (ADR-108). Equivalent to
		// presets.readOnly() but evaluated per call, so toggling the setting takes
		// effect immediately in both directions instead of at the next server
		// start. READ is the only operation read-only permits; EXECUTE is denied
		// too, matching presets.readOnly().
		if (this.isReadOnly?.() && type !== OperationType.READ) {
			return false;
		}

		const perms = this.settings.permissions;

		switch (type) {
			case OperationType.READ:
				return perms.read;
			case OperationType.CREATE:
				return perms.create;
			case OperationType.UPDATE:
				return perms.update;
			case OperationType.DELETE:
				return perms.delete;
			case OperationType.MOVE:
				return perms.move;
			case OperationType.RENAME:
				return perms.rename;
			case OperationType.COPY:
				return perms.create && perms.read; // Copy requires both
			case OperationType.EXECUTE:
				return perms.execute;
			default:
				return false;
		}
	}

	/** Whether the settings, apart from .mcpignore, restrict which paths can be read. */
	hasPathSettings(): boolean {
		const { blockedPaths, allowedPaths, sandboxMode } = this.settings;
		return !!blockedPaths?.length || !!allowedPaths?.length || !!sandboxMode;
	}

	/**
	 * Checks if a path is in the blocked list
	 */
	private isPathBlocked(path: string, quiet = false): boolean {
		if (!quiet) {
			Debug.log(`🔍 Checking if path is blocked: "${path}"`);
		}
		
		// Always block access to .mcpignore file itself for security
		if (path === '.mcpignore' || path === '/.mcpignore') {
			if (!quiet) {
				Debug.log(`Path blocked - .mcpignore file is protected: ${path}`);
			}
			return true;
		}

		// Check .mcpignore patterns if available
		if (!quiet) {
			Debug.log(`🔍 .mcpignore check - ignoreManager: ${!!this.ignoreManager}, enabled: ${this.ignoreManager?.getEnabled()}`);
		}
		if (this.ignoreManager && this.ignoreManager.getEnabled()) {
			const isExcluded = this.ignoreManager.isExcluded(path);
			if (!quiet) {
				Debug.log(`🔍 .mcpignore exclusion check for "${path}": ${isExcluded}`);
			}
			if (isExcluded) {
				if (!quiet) {
					Debug.log(`Path blocked by .mcpignore: ${path}`);
				}
				return true;
			}
		}

		// Then check blockedPaths setting
		if (!quiet) {
			Debug.log(`🔍 blockedPaths check - array: ${JSON.stringify(this.settings.blockedPaths)}`);
		}
		if (!this.settings.blockedPaths || this.settings.blockedPaths.length === 0) {
			if (!quiet) {
				Debug.log(`🔍 No blockedPaths configured, path "${path}" is not blocked`);
			}
			return false;
		}

		const isBlockedBySettings = this.settings.blockedPaths.some(pattern => 
			this.matchesPattern(path, pattern)
		);
		if (!quiet) {
			Debug.log(`🔍 blockedPaths pattern match result for "${path}": ${isBlockedBySettings}`);
		}
		
		return isBlockedBySettings;
	}

	/**
	 * Checks .mcpignore `readonly:` rules (#275). Only the ignore manager knows
	 * them; there is no settings-side equivalent.
	 */
	private isPathReadOnly(path: string): boolean {
		return !!this.ignoreManager?.getEnabled() && this.ignoreManager.isReadOnly(path);
	}

	/**
	 * Checks if a path is in the allowed list (if specified)
	 */
	private isPathAllowed(path: string): boolean {
		// If no allowed paths specified, all paths are allowed
		if (!this.settings.allowedPaths || this.settings.allowedPaths.length === 0) {
			return true;
		}

		return this.settings.allowedPaths.some(pattern => 
			this.matchesPattern(path, pattern)
		);
	}

	/**
	 * Simple pattern matching (supports * wildcard)
	 */
	private matchesPattern(path: string, pattern: string): boolean {
		// Convert pattern to regex
		const regexPattern = pattern
			.replace(/[.+?^${}()|[\]\\]/g, '\\$&') // Escape special chars
			.replace(/\*/g, '.*'); // Convert * to .*
		
		const regex = new RegExp(`^${regexPattern}$`);
		return regex.test(path);
	}

	/**
	 * True when a validated vault path is the sandbox folder or under it.
	 * Compares whole segments, so `sandbox` does not admit `sandbox-secret/`,
	 * and keeps case, since this check grants access.
	 */
	private isInSandbox(vaultPath: string, sandbox: string): boolean {
		const dir = sandbox.replace(/\\/g, '/').replace(/^(?:\.?\/)+|\/+$/g, '');
		return dir === '' || vaultPath === dir || vaultPath.startsWith(`${dir}/`);
	}

	/**
	 * Validates that operations stay within sandbox
	 */
	private validateSandboxPath(operation: ValidatedOperation): void {
		const sandbox = this.settings.sandboxMode!;
		
		if (operation.path && !this.isInSandbox(operation.path, sandbox)) {
			throw new SecurityError(
				`Path must be within sandbox: ${sandbox}`,
				'SANDBOX_VIOLATION'
			);
		}

		if (operation.targetPath && !this.isInSandbox(operation.targetPath, sandbox)) {
			throw new SecurityError(
				`Target path must be within sandbox: ${sandbox}`,
				'SANDBOX_VIOLATION'
			);
		}
	}

	/**
	 * Logs security events for auditing
	 */
	private logSecurityEvent(
		operation: VaultOperation,
		result: 'allowed' | 'blocked',
		reason?: string,
		error?: string
	): void {
		if (!this.settings.logSecurityEvents) return;

		const entry: SecurityLogEntry = {
			timestamp: Date.now(),
			operation,
			result,
			reason,
			error
		};

		this.auditLog.push(entry);

		// Keep log size manageable
		if (this.auditLog.length > this.maxLogEntries) {
			this.auditLog.shift();
		}

		// Log to debug console
		if (result === 'blocked') {
			Debug.log(`🚫 Security blocked: ${operation.type} on ${operation.path} - ${reason}`);
		} else if (Debug.isDebugMode()) {
			Debug.log(`✅ Security allowed: ${operation.type} on ${operation.path}`);
		}
	}

	/**
	 * Updates security settings
	 */
	updateSettings(settings: Partial<SecuritySettings>): void {
		this.settings = { ...this.settings, ...settings };
		Debug.log('🔐 Security settings updated', this.settings);
	}

	/**
	 * Gets current security settings
	 */
	getSettings(): SecuritySettings {
		return { 
			...this.settings,
			permissions: { ...this.settings.permissions }
		};
	}

	/**
	 * Gets security audit log
	 */
	getAuditLog(): SecurityLogEntry[] {
		return [...this.auditLog];
	}

	/**
	 * Clears security audit log
	 */
	clearAuditLog(): void {
		this.auditLog = [];
		Debug.log('🧹 Security audit log cleared');
	}

	/**
	 * Quick preset configurations
	 */
	static presets = {
		readOnly: (): Partial<SecuritySettings> => ({
			permissions: {
				read: true,
				create: false,
				update: false,
				delete: false,
				move: false,
				rename: false,
				execute: false
			}
		}),
		
		// "Can reorganise, cannot destroy": delete is denied, and because delete is
		// denied the create+delete composition cannot stand in for it either.
		//
		// execute is denied for the same reason. It used to be true, correctly, when
		// EXECUTE meant openFile — opening a note is inert and reversible. EXECUTE
		// now means running an arbitrary Obsidian command by id, and the command
		// palette contains "Delete current file", so leaving it true would let
		// safeMode authorise exactly what delete:false exists to prevent.
		safeMode: (): Partial<SecuritySettings> => ({
			permissions: {
				read: true,
				create: true,
				update: true,
				delete: false,
				move: true,
				rename: true,
				execute: false
			}
		}),
		
		fullAccess: (): Partial<SecuritySettings> => ({
			permissions: {
				read: true,
				create: true,
				update: true,
				delete: true,
				move: true,
				rename: true,
				execute: true
			}
		})
	};
}