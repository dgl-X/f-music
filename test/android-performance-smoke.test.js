import assert from 'node:assert/strict';
import test from 'node:test';
import { PACKAGE, assertTestTarget, parseStartup, parseGraphics, summarize, runSmoke } from '../android/scripts/performance-smoke.mjs';

test('Android startup timing rejects failed and reused Activity launches', () => {
  assert.equal(parseStartup('Status: ok\nTotalTime: 124\nWaitTime: 130\nComplete'), 124);
  for (const text of ['Error: Activity class does not exist', 'TotalTime: 10\nWarning: Activity not started', 'Status: timeout\nTotalTime: 10', 'Complete']) {
    assert.throws(() => parseStartup(text));
  }
});

test('Android smoke only accepts an explicit emulator and isolated package', async () => {
  assert.doesNotThrow(() => assertTestTarget('emulator-5554', PACKAGE));
  for (const [serial, pkg] of [['phone123', PACKAGE], ['192.0.2.1:5555', PACKAGE], ['emulator-5554', 'org.familymusic.client']]) {
    assert.throws(() => assertTestTarget(serial, pkg));
  }
  let commands = 0;
  await assert.rejects(runSmoke({ serial: 'phone123', screen: 'library' }, () => { commands++; }));
  assert.equal(commands, 0);
});

test('Android smoke refuses a missing or release package before force-stop', async () => {
  const calls = [];
  await assert.rejects(runSmoke({ serial: 'emulator-5554', screen: 'login' }, (tool, args) => {
    calls.push(args); return args.includes('get-state') ? 'device\n' : 'Unable to find package';
  }), /debuggable/);
  assert.equal(calls.some(args => args.includes('force-stop')), false);
});

test('timing summaries and missing graphics never invent successful frames', () => {
  assert.deepEqual(summarize([30, 10, 20]), { samples: [30, 10, 20], min: 10, median: 20, p95: 30, max: 30 });
  assert.throws(() => summarize([])); assert.throws(() => summarize([NaN]));
  assert.deepEqual(parseGraphics('No process found'), { frames: null, janky_frames: null, usable: false });
  assert.deepEqual(parseGraphics('Total frames rendered: 40\nJanky frames: 3 (7.5%)'), { frames: 40, janky_frames: 3, usable: true });
});

test('isolated runner collects startup memory and graphics without clearing data', async () => {
  const calls = []; let starts = 0, memory = 0;
  const result = await runSmoke({ serial: 'emulator-5554', screen: 'library', samples: 3 }, (tool, args) => {
    calls.push(args);
    const cmd = args.slice(2).join(' ');
    if (cmd === 'get-state') return 'device\n';
    if (cmd.startsWith('shell dumpsys package')) return 'flags=[ DEBUGGABLE ]\n versionName=fixture';
    if (cmd.includes('ro.product.model')) return 'Test emulator';
    if (cmd.includes('ro.build.version.sdk')) return '35';
    if (cmd === 'shell wm size') return 'Physical size: 1080x1920';
    if (cmd.startsWith('shell am start')) return `Status: ok\nTotalTime: ${100 + starts++ * 10}\nComplete`;
    if (cmd.startsWith('shell dumpsys meminfo')) return `TOTAL PSS: ${1000 + memory++ * 100}`;
    if (cmd.startsWith('shell dumpsys gfxinfo') && !cmd.endsWith('reset')) return 'Total frames rendered: 40\nJanky frames: 2';
    if (cmd.startsWith('shell am force-stop') || cmd.startsWith('shell input swipe') || cmd.endsWith('reset')) return '';
    throw new Error(`Unexpected command ${cmd}`);
  }, async () => {});
  assert.deepEqual(result.process_cold_start_ms.samples, [100, 110, 120]);
  assert.equal(result.pss_kib_before, 1000); assert.equal(result.pss_kib_after, 1100);
  assert.equal(result.graphics.usable, true); assert.equal(result.version, 'fixture');
  assert.equal(calls.filter(args => args.includes('swipe')).length, 12);
  assert.equal(calls.filter(args => args.includes('force-stop')).length, 3);
  assert.equal(calls.some(args => args.includes('clear') || args.includes('root') || args.includes('install')), false);
  assert.equal(JSON.stringify(result).includes('emulator-5554'), false);
});
