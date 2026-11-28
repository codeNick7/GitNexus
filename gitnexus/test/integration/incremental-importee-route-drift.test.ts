/**
 * Incremental analyze after an importer stops mounting an Express router (#4221).
 *
 * A route one file declares and another mounts is stored under the router's
 * file, but its URL carries the mount prefix. When the mounting file drops the
 * mount and the import (or is deleted), the router's file is unchanged and
 * imports nothing that changed, so it used to stay out of the write set: its
 * stale Route row survived and graph identity reconciliation failed the run.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adapter from '../../src/core/lbug/lbug-adapter.js';
import { runFullAnalysis } from '../../src/core/run-analyze.js';
import { getStoragePaths } from '../../src/storage/repo-manager.js';
import { commitAll, initGitRepo } from '../helpers/temp-git-repo.js';
import { createTempDir } from '../helpers/test-db.js';

const USERS_ROUTES = `import { Router } from 'express';

export const usersRouter = Router();
usersRouter.get('/list', (_req, res) => {
  res.json([]);
});
`;
const APP_MOUNTING = `import express from 'express';
import { usersRouter } from './users.routes';

const app = express();
app.use('/api/users', usersRouter);
export default app;
`;
const APP_PLAIN = `import express from 'express';

const app = express();
export default app;
`;

const analyze = () =>
  runFullAnalysis(repo, { skipAgentsMd: true, skipSkills: true }, { onProgress: () => {} });

async function routes(): Promise<string[]> {
  await adapter.initLbug(getStoragePaths(repo).lbugPath);
  try {
    const rows = await adapter.executeQuery(
      'MATCH (n:Route) RETURN n.id AS id, n.filePath AS filePath',
    );
    return rows.map((r: { id: string; filePath: string }) => `${r.id} @ ${r.filePath}`).sort();
  } finally {
    await adapter.closeLbug();
  }
}

let temp: Awaited<ReturnType<typeof createTempDir>>;
let repo: string;

beforeEach(async () => {
  temp = await createTempDir();
  const root = await fs.realpath(temp.dbPath);
  const userHome = path.join(root, 'user-home');
  await fs.mkdir(userHome);
  vi.stubEnv('HOME', userHome);
  vi.stubEnv('USERPROFILE', userHome);
  vi.stubEnv('GITNEXUS_HOME', path.join(root, 'home'));
  vi.stubEnv('GITNEXUS_STORAGE_PATH', undefined);
  vi.stubEnv('GITNEXUS_STORAGE_ROOT', undefined);
  vi.stubEnv('GITNEXUS_SHARED_STORE', 'off');
  vi.stubEnv('GITNEXUS_LBUG_EXTENSION_INSTALL', 'load-only');
  repo = path.join(root, 'repo');
  await fs.mkdir(repo, { recursive: true });
  await fs.writeFile(path.join(repo, '.gitignore'), '.gitnexus/\n');
  initGitRepo(repo);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await temp.cleanup();
});

const write = (file: string, content: string) => fs.writeFile(path.join(repo, file), content);

describe('incremental analyze: importer drops an Express router mount (#4221)', () => {
  it('rewrites the router file when the mount and the import are dropped', async () => {
    await write('users.routes.ts', USERS_ROUTES);
    await write('app.ts', APP_MOUNTING);
    commitAll(repo, 'mount');
    await analyze();
    expect(await routes()).toEqual(['Route:GET /api/users/list @ users.routes.ts']);

    await write('app.ts', APP_PLAIN);
    commitAll(repo, 'drop mount');
    const result = await analyze();
    expect(result.rebuildReasons).toEqual([]);
    expect(await routes()).toEqual(['Route:GET /list @ users.routes.ts']);
    expect((await analyze()).alreadyUpToDate).toBe(true);
  }, 180_000);

  it('rewrites the router file when the mounting file is deleted', async () => {
    await write('users.routes.ts', USERS_ROUTES);
    await write('app.ts', APP_MOUNTING);
    commitAll(repo, 'mount');
    await analyze();

    await fs.rm(path.join(repo, 'app.ts'));
    commitAll(repo, 'delete app');
    const result = await analyze();
    expect(result.rebuildReasons).toEqual([]);
    expect(await routes()).toEqual(['Route:GET /list @ users.routes.ts']);
  }, 180_000);

  it('rewrites both routers when an outer mount is dropped', async () => {
    await write('users.routes.ts', USERS_ROUTES);
    await write(
      'api.routes.ts',
      `import { Router } from 'express';
import { usersRouter } from './users.routes';

export const apiRouter = Router();
apiRouter.use('/users', usersRouter);
`,
    );
    await write(
      'app.ts',
      `import express from 'express';
import { apiRouter } from './api.routes';

const app = express();
app.use('/api', apiRouter);
export default app;
`,
    );
    commitAll(repo, 'nested mount');
    await analyze();
    const before = await routes();

    await write('app.ts', APP_PLAIN);
    commitAll(repo, 'drop outer mount');
    const result = await analyze();
    expect(result.rebuildReasons).toEqual([]);
    const after = await routes();
    expect(after).not.toEqual(before);
    expect(after.some((r) => r.includes('/api/'))).toBe(false);
  }, 180_000);

  it('leaves an imported file alone when its rows did not change', async () => {
    await write('users.routes.ts', USERS_ROUTES);
    await write('app.ts', APP_MOUNTING);
    commitAll(repo, 'mount');
    await analyze();

    await write('app.ts', `${APP_MOUNTING}// unrelated edit\n`);
    commitAll(repo, 'touch app');
    const result = await analyze();
    expect(result.rebuildReasons).toEqual([]);
    expect(await routes()).toEqual(['Route:GET /api/users/list @ users.routes.ts']);
  }, 180_000);
});
