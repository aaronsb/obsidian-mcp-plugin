import { App } from 'obsidian';
import { NoteContext } from '../types/bases-yaml';
import { ExpressionEvaluator } from './expression-evaluator';
import { Debug } from './debug';
import { BasesReference } from './bases-reference';

/**
 * Evaluates formula expressions for Bases
 * Results are not cached: they depend on the note, the other formulas and the time.
 */
export class FormulaEngine {
  private app: App;
  private expressionEvaluator: ExpressionEvaluator;

  constructor(app: App) {
    this.app = app;
    this.expressionEvaluator = new ExpressionEvaluator(app);
  }

  /**
   * Evaluate a formula expression
   */
  async evaluate(expression: string, context: NoteContext): Promise<unknown> {
    try {
      return await this.expressionEvaluator.evaluate(expression, context);
    } catch (error) {
      const errorHint = BasesReference.getErrorHint(error as Error, { expression });
      
      Debug.log(`Formula evaluation failed: ${expression}`);
      Debug.log(`Error: ${errorHint.error}`);
      Debug.log(`Hint: ${errorHint.hint}`);
      
      if (errorHint.suggestions.length > 0) {
        Debug.log('Suggestions:', errorHint.suggestions);
      }
      
      return null;
    }
  }
}
