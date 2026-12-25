# Changelog

All notable changes to the Obsidian MCP Plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- A saved change to `.mcpignore` applies to the next request. It used to wait for **Reload patterns** or a restart. If the file is deleted, its rules stay in force until it has been missing for 10 seconds, because sync tools delete a file before they write it again.
- When path exclusions are on and `.mcpignore` cannot be read, the last rules stay in force. If it could not be read since Obsidian started, requests are refused. They used to be answered without any exclusions.
- **Add to .mcpignore** and the buttons in the settings no longer replace your rules with the template when the file cannot be read for a moment.
- Bases formulas follow changes to a note, and formulas with `now()` or `today()` follow the time. They used to keep their first value for as long as the client stayed connected.
- `edit.window`, `edit.from_buffer` and block appends through `edit.patch` write `$$`, `$&`, `$'` and `` $` `` in the new text as given. They were read as replacement patterns, which changed LaTeX and shell snippets and could copy other parts of the note into the edit.
- `vault.split` keeps those characters when they are part of the source file name.
- `vault.split` lists the files it created instead of raw JSON under a "Formatter error" line ([#402](https://github.com/aaronsb/obsidian-mcp-plugin/issues/402)). `vault.copy` of a folder names the destination, the number of files copied and the files it left out, and copies folders with more than 1,000 files whole.
- `vault.copy` with `overwrite` works when the destination does not exist yet, and a refused copy says why instead of "Source not found".
- `bases.list`, `bases.read`, `bases.query` and `bases.view` now return readable output instead of raw JSON under a "Formatter error" line ([#391](https://github.com/aaronsb/obsidian-mcp-plugin/issues/391)).
- `bases.query` and `bases.view` show the properties the view's `order` names, keep the total on large results, and say when the view's limit may hide notes. `bases.read` shows each view's settings.
- `MCPHttpServer.stop()` now releases its session-manager timer and connection-pool resources even when the server was constructed but never started, fixing the leaked intervals reported in [#352](https://github.com/aaronsb/obsidian-mcp-plugin/issues/352).
- `vault.search` with a single quoted phrase now returns only the notes that contain the phrase, instead of every note that contains one of its words ([#392](https://github.com/aaronsb/obsidian-mcp-plugin/issues/392)).
- `vault.search` also requires quoted phrases that appear with other words, with each other, or after `content:`, `file:`, `path:` and `tag:`. Quoted phrases and `AND`/`OR` terms follow `searchStrategy`.
- The server now starts on another port when the HTTPS port is taken, as it already did for HTTP. A new HTTPS port is set with an **Apply** button and restarts a running server ([#398](https://github.com/aaronsb/obsidian-mcp-plugin/issues/398)).
- `vault.list` with `page` or `pageSize` lists every entry of the page. A page of more than 30 files or 20 folders used to end in "... and N more", and the next-page hint started after the page, so those entries were only reachable with `raw: true`.

### Changed
- ⚠️ BREAKING: `vault.read` is now **faithful by default** (ADR-203, [#133](https://github.com/aaronsb/obsidian-mcp-plugin/issues/133)). It returns the **complete, byte-exact file source** (no more newline-flattened fragments) when the file fits a ~50k-char budget. Large files return a **verbatim page 1 with absolute line bookends** (`page=N` to continue) instead of a context-breaking raw dump. `returnFullFile: true` is the explicit whole-large-file override; `query`/`strategy`/`maxFragments` still return semantic fragments. The structured envelope no longer double-encodes the body. Clients that relied on the old fragmented default should pass fragment params explicitly.

### Security
- With authentication turned off, or without an API key, websites can no longer use the server. A site open in your browser could read and change the vault before, even with the server listening only on your own computer. Pages served from your own computer are still accepted.
- The status page at `/` no longer names the vault, and a malformed request without a valid key no longer gets a stack trace.
- Expressions in `.base` files can no longer run code. A crafted filter or formula could get past the evaluator's check of member names and run any JavaScript inside Obsidian. Expressions can now call only a fixed list of functions and methods. An expression that calls anything else, such as `tags.map(...)`, is now `false` as a whole.
- A `.base` expression no longer changes the note's cached properties when it sorts or reverses a list, and a note property named `date` or `file` no longer hides the function or object of that name.
- Paths that start with `file:` are refused. Obsidian on desktop resolves them to files anywhere on the computer, so a connected client could read, and with write permission change, files outside the vault.
- Every action now applies `.mcpignore` and the other path rules. Bases, Dataview, graph search, paged folder lists, `./` paths, folder copies and the active-note view could show excluded notes.
- Dataview `csv()` reads only CSV files in the vault, no longer web addresses or files elsewhere on disk.
- 🔴 CRITICAL: Identified authentication vulnerability - no API key validation ([#9](https://github.com/aaronsb/obsidian-mcp-plugin/issues/9))
- 🔴 CRITICAL: Identified path traversal vulnerability in file operations ([#10](https://github.com/aaronsb/obsidian-mcp-plugin/issues/10))
- 🟠 HIGH: Identified missing input validation across all operations ([#11](https://github.com/aaronsb/obsidian-mcp-plugin/issues/11))
- 🟠 HIGH: Identified insecure session management implementation ([#12](https://github.com/aaronsb/obsidian-mcp-plugin/issues/12))

## [0.9.3] - 2025-01-19

### Added
- **Enhanced Tag Search**: Search now includes frontmatter tags in addition to content tags (thanks @lukemt!) ([#28](https://github.com/aaronsb/obsidian-mcp-plugin/issues/28))
- **Dynamic HTTPS Configuration**: Configuration examples automatically adapt based on certificate type
  - NODE_TLS_REJECT_UNAUTHORIZED only shown when using self-signed certificates
  - Informational notes guide users based on their certificate configuration
- **Clearer Server Settings**: Separate "Enable HTTP Server" and "Enable HTTPS Server" toggles
  - At least one protocol must always be enabled
  - Dynamic descriptions explain when each can be disabled
  - Status bar shows active protocols (HTTP/HTTPS/both)

### Fixed
- **Windows Configuration**: Added documentation for Windows-specific command line parsing issues ([#30](https://github.com/aaronsb/obsidian-mcp-plugin/issues/30))
- **Port Conflict Detection**: Fixed false detection of own running server as a conflict
  - Port availability only checked when changing ports or starting server
  - No longer shows confusing "port in use" messages for running server

### Changed
- Security policy (SECURITY.md) for vulnerability reporting
- Contributing guidelines (CONTRIBUTING.md)
- Issue templates for bug reports and feature requests
- GitHub labels for security, priority, and technical debt tracking
- Comprehensive security audit documentation
- Project structure improved with proper open-source documentation

## [0.5.14] - 2025-01-11

### Added
- **Advanced File Operations**: New vault actions for complex file manipulation
  - `split` - Split files into multiple parts with 4 strategies:
    - `heading` - Split by markdown heading levels
    - `delimiter` - Split by custom delimiter string
    - `lines` - Split by line count per file
    - `size` - Split by character count with smart word boundaries
  - `combine` - Merge multiple files into one with options:
    - Custom separators between files
    - Optional filename headers
    - Sort files before combining (by name/size/date)
  - `concatenate` - Simple two-file joining (append/prepend/new)
  - All operations include semantic workflow hints
  - Smart content preservation in split operations

## [0.5.13] - 2025-01-10

### Added
- **File Management Operations**: New vault actions for organizing files
  - `move` - Move files to new locations with automatic link updates
  - `rename` - Rename files in place with automatic link updates
  - `copy` - Create copies of files with optional overwrite
  - All operations include semantic workflow hints for next actions
  - Uses native Obsidian file manager when available for link preservation
  - Fallback to copy/delete for environments without direct API access

## [0.5.12] - 2025-01-07

### Changed
- **Enhanced Tool Descriptions**: Improved clarity for AI agents
  - Added single emoji per operation for visual categorization (📁✏️👁️💡ℹ️🕸️)
  - Clarified action descriptions with specific use cases
  - Refined parameter descriptions to avoid ambiguity
  - Better disambiguation between similar actions (e.g., window vs file)
  - Balanced approach: ~17% character increase for significant clarity gains

### Design Philosophy
- Single emoji per operation category to aid visual scanning
- No emojis in parameters to avoid style contamination in user content
- Trust the semantic hinting layer for workflow guidance
- Focus on what makes each action unique

## [0.5.11] - 2025-07-07

### Added
- **Structured Patch Targeting**: Precise document modifications
  - Target headings with `targetType: 'heading'` and nested paths like "Section::Subsection"
  - Target blocks with `targetType: 'block'` using block IDs (^blockId)
  - Target frontmatter with `targetType: 'frontmatter'` for field updates
  - All modes support append, prepend, and replace operations

### Technical Implementation
- New helper methods: `patchHeading()`, `patchBlock()`, `patchFrontmatter()`
- Intelligent section boundary detection for heading operations
- Automatic frontmatter creation if none exists
- Maintains exact whitespace and formatting of untargeted content
- 7 comprehensive unit tests covering all patch modes

### Fixed
- Patch operations now properly handle structured targeting as originally designed
- Resolved disconnect between semantic API design and implementation

## [0.5.10] - 2025-07-07

### Fixed
- **Patch Operation Silent Failures**: Resolved parameter mismatch issue
  - Patch operations were returning success without modifying files
  - Fixed parameter passing between semantic router and API layer
  - The router now correctly maps `oldText`/`newText` to `old_text`/`new_text`
  - Resolves issue #4 where patch operations failed silently

### Changed
- Updated semantic router to properly pass patch parameters
- Maintained backward compatibility with existing patch operations

## [0.5.9] - 2025-07-05

### Added
- **True Concurrent Sessions Support**: Multiple AI agents can work simultaneously without blocking
  - Session-isolated MCP server pool architecture
  - Each session gets its own complete MCP server instance
  - Automatic session management with 1-hour timeout
  - Session reuse for reconnecting clients
- **Session Monitoring**: New `obsidian://session-info` resource shows active sessions
- **Enhanced Documentation**: 
  - mcp-remote configuration for Claude Desktop
  - Dynamic resource count in plugin settings
  - Both direct HTTP and mcp-remote options documented

### Fixed
- Concurrent sessions now truly run in parallel without interference
- Graph traversal operations no longer block other sessions
- Session context properly isolated between connections
- Plugin settings UI shows all available resources

### Changed
- Moved concurrency isolation to a higher architectural level
- MCP SDK remains unaware of concurrency (simpler, cleaner design)
- Transparent request routing to session-specific servers

## [0.5.8c] - 2025-07-05

### Added
- Session-isolated MCP server pool architecture for true concurrent processing
- MCPServerPool class to manage multiple isolated server instances
- Server pool statistics in session-info resource

### Fixed
- Concurrent sessions now truly run in parallel without interference
- Graph traversal operations no longer block other sessions
- Session context properly isolated between connections

### Changed
- Moved concurrency isolation to a higher architectural level
- Each session gets its own complete MCP server instance
- MCP SDK remains unaware of concurrency (simpler, cleaner design)
- Transparent request routing to session-specific servers

## [0.5.8b] - 2025-07-05

### Added
- Worker thread infrastructure for CPU-intensive operations
- WorkerManager for session-based worker lifecycle
- Semantic worker for processing search and graph operations

### Changed
- Updated build process to compile worker scripts
- Operations can be offloaded to worker threads

### Fixed
- Attempted to resolve concurrent session blocking (partial fix)

## [0.5.8a] - 2025-07-05

### Added
- **Concurrent Sessions Support**: Multiple AI agents can now work simultaneously
  - Session-based connection pooling with up to 32 concurrent operations
  - Each MCP client gets a unique session ID for isolation
  - Session tracking and automatic cleanup after 1 hour of inactivity
  - New `obsidian://session-info` resource for monitoring active sessions
  
- **Worker Thread Infrastructure**: Foundation for parallel processing
  - Worker manager for handling CPU-intensive operations
  - Prepared infrastructure for offloading search and graph traversal
  - Non-blocking architecture to keep Obsidian UI responsive
  
- **Enhanced Connection Pool**: Improved request handling
  - Queue-based processing with configurable limits
  - Session-aware request routing
  - Automatic resource cleanup and error recovery

### Changed
- Updated MCP server to support session headers (`Mcp-Session-Id`)
- Enhanced debug logging to include session information
- Improved request processing pipeline for better concurrency

### Technical Details
- Added `ConnectionPool` class for managing concurrent requests
- Added `SessionManager` for tracking and expiring sessions
- Added `WorkerManager` for future worker thread operations
- Prepared semantic worker script for parallel processing

## Previous Versions

See git history for changes before v0.5.8a