import { App, getAllTags, LinkCache } from 'obsidian';
import { parse, eval as evaluateAst } from 'expression-eval';
import { NoteContext } from '../types/bases-yaml';
import { Debug } from './debug';
import { BasesReference } from './bases-reference';

/**
 * What keeps a `.base` expression from running arbitrary JavaScript (ADR-201).
 *
 * expression-eval has no access to globals, but on its own it reads any member
 * and calls any function it finds, and every JavaScript value leads to the
 * `Function` constructor. Its own check of member names can be deceived: it
 * converts a computed key to text twice, and an object can answer differently
 * each time. So the tree is restricted before the library sees it:
 *
 * - Only the functions and methods listed here can be called, by name. Nothing
 *   listed can change a value, bind another function, or make one from text.
 *   sort() and reverse() would change the list they are called on, which can
 *   belong to Obsidian's metadata cache, so they are replaced by versions that
 *   return a new list.
 * - Names that lead to a prototype or a constructor cannot be read.
 * - A computed key goes through {@link memberKey}, once, before the library uses it.
 * - Node types that are not handled here are refused.
 */
const FORBIDDEN_MEMBERS = new Set([
  'constructor', '__proto__', 'prototype',
  '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
]);

const GLOBAL_FUNCTIONS = new Set([
  'date', 'now', 'today', 'number', 'string', 'iff', 'choice', 'min', 'max', 'abs', 'round', 'list',
]);

const METHODS = new Set([
  // file
  'hasTag', 'inFolder', 'hasLink', 'hasProperty',
  // Text and lists. contains, first, last and unique are Obsidian's own additions.
  'contains', 'includes', 'indexOf', 'lastIndexOf', 'at', 'slice', 'concat', 'toString',
  'startsWith', 'endsWith', 'toLowerCase', 'toUpperCase', 'trim', 'trimStart', 'trimEnd', 'split', 'replace',
  'replaceAll', 'match', 'search', 'substring', 'substr', 'charAt', 'charCodeAt', 'codePointAt', 'padStart', 'padEnd',
  'repeat', 'normalize', 'trimLeft', 'trimRight', 'toLocaleLowerCase', 'toLocaleUpperCase', 'localeCompare',
  'join', 'flat', 'first', 'last', 'unique',
  // Numbers
  'toFixed', 'toPrecision', 'toExponential', 'toLocaleString',
  // Dates
  'getTime', 'valueOf', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'getSeconds',
  'getMilliseconds', 'getTimezoneOffset', 'getUTCFullYear', 'getUTCMonth', 'getUTCDate', 'getUTCDay', 'getUTCHours',
  'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds', 'toUTCString', 'toISOString', 'toJSON', 'toDateString', 'toTimeString', 'toLocaleDateString',
  'toLocaleTimeString',
]);

/** Methods called as functions on a copy of the list. */
const COPYING_METHODS = new Map([
  ['sort', 'sorted'], ['toSorted', 'sorted'], ['reverse', 'reversed'], ['toReversed', 'reversed'],
]);

/**
 * The name under which restrict() calls a function. The space keeps it apart from
 * everything an expression can name, and from note properties: a note with a
 * `date` property can still use date().
 */
const internal = (name: string): string => ` ${name}`;

/** Minimal structural view of the jsep AST nodes. */
interface AstNode {
  type: string;
  [key: string]: unknown;
}

function assertAllowedName(name: string): void {
  if (FORBIDDEN_MEMBERS.has(name)) throw new Error(`Access to member "${name}" is not allowed`);
}

/** A computed key as plain text or a number, checked. An object is refused, because its text can change. */
function memberKey(key: unknown): string | number {
  if (typeof key !== 'string' && typeof key !== 'number') throw new Error('A key in [ ] must be text or a number');
  assertAllowedName(String(key));
  return key;
}

/** Applies the rules above to a parsed expression. Throws when it breaks one. */
function restrict(node: AstNode): void {
  const visit = (...keys: string[]) => keys.forEach((key) => restrict(node[key] as AstNode));

  switch (node.type) {
    case 'Literal':
      return;
    case 'Identifier':
      return assertAllowedName(node.name as string);
    case 'ArrayExpression':
      return (node.elements as AstNode[]).forEach(restrict);
    case 'UnaryExpression':
      return visit('argument');
    case 'BinaryExpression':
    case 'LogicalExpression':
      return visit('left', 'right');
    case 'ConditionalExpression':
      return visit('test', 'consequent', 'alternate');
    case 'MemberExpression':
      visit('object', 'property');
      if (node.computed) {
        node.property = { type: 'CallExpression', callee: { type: 'Identifier', name: internal('key') }, arguments: [node.property] };
      }
      return;
    case 'CallExpression': {
      const callee = node.callee as AstNode;
      const isMethod = callee.type === 'MemberExpression' && !callee.computed;
      const name = isMethod ? (callee.property as AstNode).name : callee.type === 'Identifier' ? callee.name : undefined;
      (node.arguments as AstNode[]).forEach(restrict);
      const copying = isMethod ? COPYING_METHODS.get(name as string) : undefined;
      if (copying) {
        restrict(callee.object as AstNode);
        node.callee = { type: 'Identifier', name: internal(copying) };
        node.arguments = [callee.object];
        return;
      }
      if (!(isMethod ? METHODS : GLOBAL_FUNCTIONS).has(name as string)) {
        throw new Error(`Calling ${typeof name === 'string' ? `"${name}"` : 'this'} is not allowed in Bases expressions`);
      }
      if (isMethod) return restrict(callee);
      callee.name = internal(name as string);
      return;
    }
    default:
      throw new Error(`${node.type} is not allowed in Bases expressions`);
  }
}

/**
 * Evaluates Bases filter and formula expressions
 * Supports JavaScript-like syntax with property access and function calls
 */
export class ExpressionEvaluator {
  private app: App;

  constructor(app: App) {
    this.app = app;
  }

  /**
   * Evaluate an expression string in the context of a note
   */
  evaluate(expression: string, context: NoteContext): unknown {
    try {
      // Create a safe evaluation context
      const evalContext = this.createEvalContext(context);
      
      // Debug logging
      if (Debug.isDebugMode()) {
        Debug.log(`Evaluating expression: "${expression}"`);
        Debug.log('Context frontmatter:', context.frontmatter);
        Debug.log('Available context keys:', Object.keys(evalContext));

        // Log specific values that might be referenced in the expression
        if (expression.includes('status')) {
          Debug.log('status value:', evalContext['status'] || (evalContext['note'] as Record<string, unknown> | undefined)?.['status']);
        }
        if (expression.includes('priority')) {
          Debug.log('priority value:', evalContext['priority'] || (evalContext['note'] as Record<string, unknown> | undefined)?.['priority']);
        }
      }
      
      // `.base` files are synced and shared, so this must not run arbitrary
      // JavaScript (ADR-201). See restrict().
      const ast = parse(expression);
      restrict(ast as unknown as AstNode);
      const result: unknown = evaluateAst(ast, evalContext);
      if (typeof result === 'function') throw new Error('The expression names a function without calling it');
      
      if (Debug.isDebugMode()) {
        Debug.log(`Expression result: ${String(result)}`);
      }
      
      return result;
    } catch (error) {
      const errorHint = BasesReference.getErrorHint(error as Error, { expression });
      
      Debug.log(`Expression evaluation failed for: ${expression}`);
      Debug.log(`Error: ${errorHint.error}`);
      Debug.log(`Hint: ${errorHint.hint}`);
      
      if (errorHint.suggestions.length > 0) {
        Debug.log('Suggestions:', errorHint.suggestions);
      }
      
      if (errorHint.examples && errorHint.examples.length > 0) {
        Debug.log('Examples:', errorHint.examples);
      }
      
      return false;
    }
  }

  /**
   * Create the evaluation context with all available variables and functions
   */
  private createEvalContext(context: NoteContext): Record<string, unknown> {
    const { file, frontmatter, formulas, cache } = context;
    
    // File properties object
    const fileObj = {
      name: file.basename,
      path: file.path,
      folder: file.parent?.path || '',
      ext: file.extension,
      size: file.stat.size,
      ctime: new Date(file.stat.ctime),
      mtime: new Date(file.stat.mtime),
      tags: cache ? (getAllTags(cache) || []) : [],
      links: cache?.links?.map((l: LinkCache) => l.link) || [],

      // File functions
      hasTag: (...tags: string[]) => {
        const fileTags = (cache ? (getAllTags(cache) || []) : []).map(tag => tag.toLowerCase());
        return tags.some(tag => {
          // Handle both with and without # prefix
          const normalizedTag = (tag.startsWith('#') ? tag : `#${tag}`).toLowerCase();
          return fileTags.some(t => t === normalizedTag || t.startsWith(`${normalizedTag}/`));
        });
      },
      
      inFolder: (folder: string) => {
        const filePath = file.path;
        // Handle both with and without trailing slash
        const normalizedFolder = folder.endsWith('/') ? folder : folder + '/';
        return filePath.startsWith(normalizedFolder);
      },
      
      hasLink: (target: string) => {
        const links: LinkCache[] = cache?.links || [];
        // Handle both [[Link]] and Link formats
        const normalizedTarget = target.replace(/^\[\[|\]\]$/g, '');
        return links.some((link: LinkCache) => link.link === normalizedTarget);
      },
      
      hasProperty: (name: string) => {
        return name in frontmatter;
      }
    };

    // Global functions
    const globalFunctions: Record<string, unknown> = {
      // Date/time functions
      date: (str: string | Date) => {
        // If already a Date, return it
        if (str instanceof Date) return str;
        // Parse string to Date
        const parsed = new Date(str);
        if (isNaN(parsed.getTime())) {
          Debug.log(`Failed to parse date: ${str}`);
          return null;
        }
        return parsed;
      },
      now: () => new Date(),
      today: () => {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        return d;
      },
      
      // Type conversion
      number: (val: unknown) => Number(val),
      string: (val: unknown) => String(val),
      
      // Utility functions - renamed to avoid reserved word conflicts
      iff: (condition: unknown, trueVal: unknown, falseVal: unknown = null) => {
        return condition ? trueVal : falseVal;
      },
      choice: (condition: unknown, trueVal: unknown, falseVal: unknown = null) => {
        return condition ? trueVal : falseVal;
      },
      
      // Math functions
      min: (...values: number[]) => Math.min(...values),
      max: (...values: number[]) => Math.max(...values),
      abs: (n: number) => Math.abs(n),
      round: (n: number, digits: number = 0) => {
        const factor = Math.pow(10, digits);
        return Math.round(n * factor) / factor;
      },
      
      // List functions
      list: (val: unknown): unknown[] => Array.isArray(val) ? val as unknown[] : [val],

      // Called by restrict() only
      key: memberKey,
      sorted: (val: unknown) => Array.isArray(val) ? [...val as unknown[]].sort() : undefined,
      reversed: (val: unknown) => Array.isArray(val) ? [...val as unknown[]].reverse() : undefined
    };

    // Pre-process frontmatter to auto-convert date-like strings
    const processedFrontmatter: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(frontmatter)) {
      // Auto-convert date-like properties
      if (typeof value === 'string' && 
          (key.includes('date') || key.includes('Date') || 
           key === 'due' || key === 'start' || key === 'end' || 
           key === 'created' || key === 'modified')) {
        // Try to parse as date
        const parsed = new Date(value);
        if (!isNaN(parsed.getTime())) {
          processedFrontmatter[key] = parsed;
        } else {
          processedFrontmatter[key] = value;
        }
      } else {
        processedFrontmatter[key] = value;
      }
    }

    // Build the complete context
    // Without a prototype, so that a bare name finds only what is listed here.
    const evalContext = Object.assign(Object.create(null) as Record<string, unknown>, {
      // Direct access to frontmatter properties. First, so that a property named
      // `file` or `note` does not replace the objects below.
      ...processedFrontmatter,
      file: fileObj,
      note: processedFrontmatter, // note properties with dates parsed
      formula: { ...formulas }, // formula results; a copy, so that a result cannot contain itself
      ...Object.fromEntries(Object.entries(globalFunctions).map(([name, fn]) => [internal(name), fn]))
    });

    return evalContext;
  }

  /**
   * Parse a property path like "file.name" or "note.status"
   */
  resolvePropertyPath(path: string, context: NoteContext): unknown {
    const parts = path.split('.');
    
    if (parts[0] === 'file') {
      return this.resolveFileProperty(parts.slice(1).join('.'), context);
    } else if (parts[0] === 'note') {
      return this.resolveFrontmatterProperty(parts.slice(1).join('.'), context);
    } else if (parts[0] === 'formula') {
      return context.formulas?.[parts.slice(1).join('.')];
    } else {
      // Default to frontmatter
      return context.frontmatter[path];
    }
  }

  private resolveFileProperty(prop: string, context: NoteContext): unknown {
    const { file, cache } = context;
    
    switch (prop) {
      case 'name':
        return file.basename;
      case 'path':
        return file.path;
      case 'folder':
        return file.parent?.path || '';
      case 'ext':
        return file.extension;
      case 'size':
        return file.stat.size;
      case 'ctime':
        return new Date(file.stat.ctime);
      case 'mtime':
        return new Date(file.stat.mtime);
      case 'tags':
        return cache ? (getAllTags(cache) || []) : [];
      case 'links':
        return cache?.links?.map((l: LinkCache) => l.link) || [];
      default:
        return undefined;
    }
  }

  private resolveFrontmatterProperty(prop: string, context: NoteContext): unknown {
    return context.frontmatter[prop];
  }
}