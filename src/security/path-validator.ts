import { App, normalizePath } from 'obsidian';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Custom error class for security violations
 */
export class SecurityError extends Error {
	constructor(message: string, public code: string = 'SECURITY_VIOLATION') {
		super(message);
		this.name = 'SecurityError';
	}
}

/**
 * True for a path that names something outside the vault by URL scheme.
 *
 * On desktop, Obsidian turns `file:/any/path` into a file object for that place
 * on disk, and its vault methods then read and write it. Such a path has no
 * leading slash, so it looks relative and appears to resolve inside the vault.
 * Leading `./`, slashes and spaces are ignored, since normalizing removes them.
 *
 * Obsidian recognises exactly `file:`. Other capitals are refused only before a
 * slash, because `File: budget.md` and `TODO:/a.md` are ordinary names on macOS
 * and Linux.
 */
export function isExternalPath(path: string): boolean {
	const start = path.replace(/^(?:[\s\u00a0\u202f/\\]|\.[/\\])+/, '');
	return start.startsWith('file:') || /^file:[/\\]/i.test(start);
}

/**
 * Industry-standard path validation following OWASP guidelines
 * Implements multiple defense layers to prevent path traversal attacks
 */
export class SecurePathValidator {
	private readonly baseDir: string;
	private readonly pathTraversalPatterns = [
		// Standard traversal sequences
		'../', '..\\',
		// URL encoded variants
		'%2e%2e%2f', '%2e%2e%5c', '%252e%252e%252f',
		'%2e%2e/', '.%2e/', '%2e./', '..%2f', '.%2f',
		// Unicode variants
		'\u002e\u002e\u002f', '\u002e\u002e\u005c',
		// Double encoding
		'..%252f', '..%255c',
		// Null byte injection
		'\0', '%00',
		// Alternative traversal
		'..../', '...\\', 
		// Windows UNC paths
		'\\\\', '//'
	];

	constructor(app: App) {
		// Get vault base path using Obsidian's adapter
		// basePath exists at runtime on FileSystemAdapter but not in public TypeScript definitions
		this.baseDir = (app.vault.adapter as unknown as { basePath: string }).basePath || '';
		
		if (!this.baseDir) {
			throw new Error('Could not determine vault base directory');
		}
		
		// Normalize the base directory itself
		this.baseDir = path.normalize(this.baseDir);
	}

	/**
	 * Validates and normalizes a path following security best practices
	 * Based on OWASP path traversal prevention guidelines
	 * 
	 * @param userPath - The user-provided path to validate
	 * @returns The validated and normalized path relative to the vault
	 * @throws SecurityError if the path is invalid or attempts traversal
	 */
	validatePath(userPath: string): string {
		const normalized = this.resolveLexical(userPath);

		// Layer 8: Real path verification (optional, only for existing files)
		// This helps prevent symlink attacks
		if (fs.existsSync(normalized)) {
			try {
				const realPath = fs.realpathSync(normalized);
				if (!this.isWithinVault(realPath)) {
					throw new SecurityError('Resolved path escapes vault boundary', 'SYMLINK_ESCAPE');
				}
			} catch {
				// File system error, let it pass for now
			}
		}

		return this.toVaultRelativePosix(normalized);
	}

	/**
	 * The normalized form of a path taken from the vault's own index, for
	 * comparing with path rules, or `null` when it is not a path in the vault.
	 * Makes no filesystem calls.
	 *
	 * Unlike `validatePath`, it does not refuse text that merely looks like an
	 * attack, because real names contain it: the folder `Ideas...` gives
	 * `Ideas.../a.md`, which contains `../`. Whatever the path resolves to is
	 * still checked.
	 */
	normalizeIndexedPath(filePath: string): string | null {
		if (!filePath || typeof filePath !== 'string' || filePath.trim().length === 0) {
			return null;
		}
		if (filePath.includes('\0') || filePath.startsWith('/') || isExternalPath(filePath)) {
			return null;
		}
		try {
			return this.toVaultRelativePosix(this.resolveInVault(filePath));
		} catch (error) {
			if (error instanceof SecurityError) {
				return null;
			}
			throw error;
		}
	}

	/**
	 * Layers 1-7 of path validation (purely lexical, zero `fs` calls).
	 * Returns the normalized absolute path within the vault.
	 */
	private resolveLexical(userPath: string): string {
		// Layer 1: Null/undefined check
		if (!userPath || typeof userPath !== 'string') {
			throw new SecurityError('Invalid path: path must be a non-empty string', 'INVALID_PATH');
		}

		// Layer 2: Input validation - Reject dangerous patterns
		if (this.containsDangerousPatterns(userPath)) {
			throw new SecurityError('Path contains forbidden sequences', 'FORBIDDEN_PATTERN');
		}

		// Layer 3: Path type validation - Reject absolute paths
		if (this.isAbsolutePath(userPath) || isExternalPath(userPath)) {
			throw new SecurityError('Absolute paths are not allowed', 'ABSOLUTE_PATH');
		}

		return this.resolveInVault(userPath);
	}

	/** Layers 4-7: the normalized absolute path, which must be in the vault. */
	private resolveInVault(userPath: string): string {
		// Layer 4: Obsidian normalization - Use framework's built-in normalizer
		// This handles things like converting backslashes to forward slashes
		const obsidianNormalized = normalizePath(userPath);

		// Layer 5: Node.js path resolution - Resolve to absolute path
		const resolved = path.resolve(this.baseDir, obsidianNormalized);
		
		// Layer 6: Path normalization - Remove any remaining ../
		const normalized = path.normalize(resolved);

		// Layer 7: Boundary validation - Ensure path stays within vault
		if (!this.isWithinVault(normalized)) {
			throw new SecurityError('Path escapes vault boundary', 'VAULT_ESCAPE');
		}

		return normalized;
	}

	private toVaultRelativePosix(normalizedAbsPath: string): string {
		// Return the path relative to vault root for Obsidian API
		const relativePath = path.relative(this.baseDir, normalizedAbsPath);
		
		// Final safety check - relative path shouldn't start with ..
		if (relativePath.startsWith('..')) {
			throw new SecurityError('Invalid relative path', 'INVALID_RELATIVE');
		}

		// Convert to forward slashes for Obsidian
		const vaultPath = relativePath.split(path.sep).join('/');

		// Checked again on the result, because resolving can uncover a scheme
		// that was not at the start: `notes/./../file:/etc/hosts`.
		if (isExternalPath(vaultPath)) {
			throw new SecurityError('Absolute paths are not allowed', 'ABSOLUTE_PATH');
		}
		return vaultPath;
	}

	/**
	 * Checks if a path contains dangerous patterns that could indicate traversal attempts
	 */
	private containsDangerousPatterns(input: string): boolean {
		const lowerInput = input.toLowerCase();
		return this.pathTraversalPatterns.some(pattern => 
			lowerInput.includes(pattern.toLowerCase())
		);
	}

	/**
	 * Checks if a path is absolute
	 */
	private isAbsolutePath(userPath: string): boolean {
		// Unix absolute path
		if (userPath.startsWith('/')) return true;
		
		// Windows absolute path (C:\, D:\, etc.)
		if (/^[A-Za-z]:[\\/]/.test(userPath)) return true;
		
		// UNC path (\\server\share)
		if (userPath.startsWith('\\\\')) return true;
		
		// URL-style (file://)
		if (userPath.includes('://')) return true;
		
		return false;
	}

	/**
	 * Checks if a normalized absolute path is within the vault
	 */
	private isWithinVault(normalizedPath: string): boolean {
		// Ensure both paths use the same separator and are normalized
		const vaultPath = path.normalize(this.baseDir);
		const checkPath = path.normalize(normalizedPath);
		
		// Add trailing separator to prevent partial matches
		// e.g., /vault vs /vault-other
		const vaultPathWithSep = vaultPath.endsWith(path.sep) ? vaultPath : vaultPath + path.sep;
		const checkPathWithSep = checkPath + path.sep;
		
		return checkPath === vaultPath || checkPathWithSep.startsWith(vaultPathWithSep);
	}

	/**
	 * Lexical-only variant of `isInsideDir` (no filesystem `realpathSync` calls).
	 * Used for bulk vault enumerations such as file counts where calling
	 * `realpathSync` per file across large vaults would block the UI thread.
	 */
	isLexicallyInsideDir(userPath: string, dirRel: string): boolean {
		const normalizedDir = normalizePath(dirRel).replace(/^\/+/, '');
		const dir = path.resolve(this.baseDir, normalizedDir);
		const candidate = path.resolve(this.baseDir, normalizePath(userPath));
		return this.segmentsStartWith(candidate, dir);
	}

	/**
	 * True when `userPath` names the vault-relative directory `dirRel` or
	 * anything under it.
	 *
	 * Built to refuse rather than to match exactly: segments compare
	 * case-insensitively and without trailing dots or spaces, which
	 * case-insensitive filesystems and Windows ignore, and an existing path is
	 * also compared by the real path of its deepest existing ancestor, so a
	 * symlinked folder cannot alias the directory. A false positive only
	 * refuses an unusual folder name.
	 */
	isInsideDir(userPath: string, dirRel: string): boolean {
		const dir = path.resolve(this.baseDir, normalizePath(dirRel));
		const candidate = path.resolve(this.baseDir, normalizePath(userPath));
		if (this.segmentsStartWith(candidate, dir)) return true;

		const realCandidate = this.realpathOfDeepestExisting(candidate);
		const realDir = this.realpathOfDeepestExisting(dir);
		return realCandidate !== null && realDir !== null && this.segmentsStartWith(realCandidate, realDir);
	}

	private segmentsStartWith(absPath: string, absDir: string): boolean {
		const canon = (p: string) => p.split(path.sep).filter(Boolean).map(seg => seg.replace(/[. ]+$/, '').toLowerCase());
		const target = canon(absPath);
		const dir = canon(absDir);
		return dir.length > 0 && target.length >= dir.length && dir.every((seg, i) => target[i] === seg);
	}

	/** Real path of `absPath`, resolved through its deepest existing ancestor. */
	private realpathOfDeepestExisting(absPath: string): string | null {
		let existing = absPath;
		const rest: string[] = [];
		while (!fs.existsSync(existing)) {
			const parent = path.dirname(existing);
			if (parent === existing) return null;
			rest.unshift(path.basename(existing));
			existing = parent;
		}
		try {
			return path.join(fs.realpathSync(existing), ...rest);
		} catch {
			return null;
		}
	}

	/**
	 * Gets the vault base directory (for testing/debugging)
	 */
	getBaseDir(): string {
		return this.baseDir;
	}
}

/**
 * TypeScript Branded Type for compile-time safety
 * Ensures only validated paths are used in file operations
 */
export type ValidatedPath = string & { readonly __brand: 'ValidatedPath' };

/**
 * Type-safe path validator that returns branded types
 */
export class TypeSafePathValidator extends SecurePathValidator {
	validatePath(userPath: string): ValidatedPath {
		const validated = super.validatePath(userPath);
		return validated as ValidatedPath;
	}
}