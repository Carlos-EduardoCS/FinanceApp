import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execute = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const serverURL = pathToFileURL(fileURLToPath(new URL('../server.mjs', import.meta.url))).href;

test('Vercel imports a native request handler without binding a socket and serves the complete app', { timeout: 20_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-runtime-'));
  const dataDir = join(directory, 'must-not-exist');
  // The hosted runtime owns the socket. Import must finish without listen() or a callback.
  const smoke = `
    import assert from 'node:assert/strict';
    import http from 'node:http';
    import { access } from 'node:fs/promises';
    let captured = null;
    let captureCount = 0;
    const originalListen = http.Server.prototype.listen;
    http.Server.prototype.listen = function () {
      captured = this;
      captureCount += 1;
      http.Server.prototype.listen = originalListen;
      return this;
    };
    const watchdog = setTimeout(() => {
      console.error('Native server import did not finish after capture.');
      process.exit(1);
    }, 10_000);
    try {
      const loaded = await import(${JSON.stringify(serverURL)});
      assert.equal(typeof loaded.default, 'function', 'The deployed runtime requires a default request handler.');
      assert.equal(captureCount, 0, 'Import must not bind or capture a listening socket.');
      http.Server.prototype.listen = originalListen;
      captured = http.createServer(loaded.default);
      assert.equal(captured.listening, false);
      await new Promise((resolve, reject) => {
        captured.once('error', reject);
        originalListen.call(captured, 0, '127.0.0.1', () => {
          captured.off('error', reject);
          resolve();
        });
      });
      const origin = 'http://127.0.0.1:' + captured.address().port;
      const statuses = {};
      const index = await fetch(origin + '/');
      statuses.index = index.status;
      assert.equal(index.status, 200);
      assert.match(index.headers.get('content-type'), /text\\/html/);
      assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
      assert.ok((await index.text()).includes('id="welcome-screen"'), 'The welcome page must be served.');
      for (const [name, path, type] of [
        ['script', '/app.mjs', /javascript/],
        ['styles', '/styles.css', /text\\/css/],
      ]) {
        const response = await fetch(origin + path);
        statuses[name] = response.status;
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), type);
        assert.ok((await response.text()).length > 0);
      }
      const head = await fetch(origin + '/', { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.ok(Number(head.headers.get('content-length')) > 0);
      assert.equal(await head.text(), '');
      const health = await fetch(origin + '/api/health');
      statuses.health = health.status;
      assert.equal(health.status, 503);
      assert.equal(health.headers.get('cache-control'), 'no-store');
      assert.equal(typeof (await health.json()).error, 'string');
      const privateProfile = await fetch(origin + '/api/profile');
      statuses.privateProfile = privateProfile.status;
      assert.equal(privateProfile.status, 401);
      await assert.rejects(access(process.env.DATA_DIR), error => error.code === 'ENOENT');
      console.log('RUNTIME_RESULT ' + JSON.stringify({ captureCount, statuses, privateStorageCreated: false }));
    } finally {
      clearTimeout(watchdog);
      http.Server.prototype.listen = originalListen;
      if (captured?.listening) await new Promise(resolve => captured.close(resolve));
    }
  `;
  try {
    const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', smoke], {
      cwd: projectRoot,
      timeout: 15_000,
      env: {
        ...process.env,
        VERCEL: '1',
        DATABASE_URL: '',
        POSTGRES_URL: '',
        DATA_DIR: dataDir,
        HOST: '127.0.0.1',
        PORT: '0',
      },
    });
    const resultLine = stdout.split(/\r?\n/).find(line => line.startsWith('RUNTIME_RESULT '));
    assert.ok(resultLine, 'The isolated runtime must report a completed smoke check.');
    assert.deepEqual(JSON.parse(resultLine.slice('RUNTIME_RESULT '.length)), {
      captureCount: 0,
      statuses: { index: 200, script: 200, styles: 200, health: 503, privateProfile: 401 },
      privateStorageCreated: false,
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});