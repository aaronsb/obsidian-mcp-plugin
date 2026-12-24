import { SemanticRouter } from '../src/semantic/router';
import { ObsidianAPI } from '../src/utils/obsidian-api';
import { App } from 'obsidian';

class SplitAPI extends ObsidianAPI {
  public created: string[] = [];

  constructor() {
    super({} as App);
  }

  async getFile(path: string): Promise<any> {
    return { path, content: 'one\n---\ntwo' };
  }

  async createFile(path: string): Promise<any> {
    this.created.push(path);
    return { success: true, path };
  }
}

describe('vault.split file names', () => {
  it('keeps $ patterns from the source name and extension', async () => {
    const api = new SplitAPI();

    await new SemanticRouter(api).route({
      operation: 'vault',
      action: 'split',
      params: { path: "a $$ $& b.m$'d", splitBy: 'delimiter', delimiter: '---' }
    });

    expect(api.created).toEqual(["a $$ $& b-001.m$'d", "a $$ $& b-002.m$'d"]);
  });
});
