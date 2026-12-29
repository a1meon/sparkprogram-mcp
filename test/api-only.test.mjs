import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tools } from '../src/tools.mjs';
import { health } from '../src/doctor.mjs';
import { workerEnvironment } from '../src/platform.mjs';

test('only the API is selectable, including for older clients that pass mode explicitly', () => {
  const open = tools.spark_open.schema;
  for (const area of ['generate', 'canvas', 'assets']) {
    assert.ok(open.safeParse({ area }).success);
    assert.ok(open.safeParse({ area, mode: 'api' }).success);
    assert.equal(open.safeParse({ area, mode: 'browser' }).success, false);
  }
  assert.equal(tools.spark_task.schema.safeParse({ id: '123', preview: 'page' }).success, false);
});

test('installation contains no browser driver, and ignores legacy executable settings', () => {
  const require = createRequire(import.meta.url);
  const lock = require('../package-lock.json');
  assert.deepEqual(
    Object.keys(lock.packages).filter((k) => /node_modules\/(?:playwright|puppeteer)(?:-core)?$/.test(k)),
    [],
  );
  const env = workerEnvironment({ PATH: 'safe', SPARK_CHROME_PATH: 'unused' });
  assert.deepEqual(env, { PATH: 'safe' });
  const status = health();
  assert.deepEqual(status.supportedModes, ['api']);
  assert.equal(status.defaultMode, 'api');
  assert.equal('chromePath' in status, false);
  assert.equal('userDir' in status, false);
});
