import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareDeployment } from '../scripts/prepare-deploy.mjs';

test('deployment preparation copies a complete app without financial files, credentials or stale builds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finance-publish-'));
  try {
    for (const name of ['storage', 'dist', 'data', 'backups', '.cache', '.vercel']) await mkdir(join(root, name));
    for (const name of ['server.mjs', 'package.json', 'package-lock.json', 'vercel.json']) await writeFile(join(root, name), '{}');
    await writeFile(join(root, 'storage', 'neon.mjs'), 'export const storage = true;');
    await writeFile(join(root, 'dist', 'index.html'), '<title>Finanças</title>');
    await writeFile(join(root, 'dist', 'sw.js'), '// release: __AURORA_BUILD__');
    await writeFile(join(root, 'dist', 'manifest.webmanifest'), '{"name":"Aurora"}');
    await writeFile(join(root, 'data', 'financas.sqlite'), 'private records');
    await writeFile(join(root, '.env.local'), 'DATABASE_URL=private-connection');
    await writeFile(join(root, 'backups', 'perfil.json'), 'financial records');
    await writeFile(join(root, '.cache', 'auth.json'), 'private-access');
    await writeFile(join(root, '.vercel', 'project.json'), JSON.stringify({ projectId: 'prj_test', orgId: 'team_test', projectName: 'finance-app', unexpectedSecret: 'private-access' }));
    const destination = await prepareDeployment(root);
    const names = await readdir(destination);
    assert.deepEqual(names.sort(), ['.vercel', '.vercelignore', 'dist', 'package-lock.json', 'package.json', 'server.mjs', 'storage', 'vercel.json'].sort());
    assert.match(await readFile(join(destination, 'dist', 'index.html'), 'utf8'), /Finanças/);
    const firstWorker = await readFile(join(destination, 'dist', 'sw.js'), 'utf8');
    assert.match(firstWorker, /release: [a-f0-9]{20}$/);
    assert.equal(await readFile(join(destination, 'dist', 'manifest.webmanifest'), 'utf8'), '{"name":"Aurora"}');
    assert.deepEqual(JSON.parse(await readFile(join(destination, '.vercel', 'project.json'), 'utf8')), { projectId: 'prj_test', orgId: 'team_test', projectName: 'finance-app' });
    await writeFile(join(destination, '.env.local'), 'stale-credential');
    const next = await prepareDeployment(root);
    assert.notEqual(next, destination);
    assert.equal(await readFile(join(next, 'dist', 'sw.js'), 'utf8'), firstWorker);
    await writeFile(join(root, 'dist', 'index.html'), '<title>Finanças atualizadas</title>');
    const updated = await prepareDeployment(root);
    assert.notEqual(await readFile(join(updated, 'dist', 'sw.js'), 'utf8'), firstWorker);
    assert.equal(await readFile(join(root, 'dist', 'sw.js'), 'utf8'), '// release: __AURORA_BUILD__');
    assert.equal((await readdir(next)).includes('.env.local'), false);
    assert.equal(await readFile(join(root, 'data', 'financas.sqlite'), 'utf8'), 'private records');
  } finally { await rm(root, { recursive: true, force: true }); }
});
