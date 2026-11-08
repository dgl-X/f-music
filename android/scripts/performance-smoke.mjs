import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export const PACKAGE = 'org.familymusic.client.smoke';

export function parseStartup(text) {
  if (/Error:|Exception|Warning: Activity not started/i.test(text)) throw new Error('Activity did not cold-start');
  const status = text.match(/^Status:\s*(\S+)/m);
  if (status && status[1] !== 'ok') throw new Error('Activity launch status is not ok');
  const value = text.match(/^TotalTime:\s*(\d+)\s*$/m);
  if (!value) throw new Error('Missing TotalTime');
  return Number(value[1]);
}

export function summarize(values) {
  if (!values.length || values.some(value => !Number.isFinite(value) || value < 0)) throw new Error('Invalid timing samples');
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values, min: sorted[0], median: sorted[Math.ceil(sorted.length / 2) - 1],
    p95: sorted[Math.ceil(sorted.length * .95) - 1], max: sorted.at(-1) };
}

export function parseGraphics(text) {
  const total = text.match(/^\s*Total frames rendered:\s*(\d+)/m);
  const janky = text.match(/^\s*Janky frames:\s*(\d+)/m);
  const frames = total ? Number(total[1]) : null;
  return { frames, janky_frames: janky ? Number(janky[1]) : null,
    usable: frames !== null && frames > 0 && janky !== null };
}

export function assertTestTarget(serial, packageName) {
  if (!/^emulator-\d+$/.test(serial) || packageName !== PACKAGE) {
    throw new Error('Only emulator-* and the isolated .smoke package are allowed');
  }
}

export async function runSmoke(options, execute = execFileSync, pause = delay) {
  assertTestTarget(options.serial, PACKAGE);
  if (!['login', 'library'].includes(options.screen)) throw new Error('Declare --screen login or library');
  const adb = (...args) => execute(options.adb || 'adb', ['-s', options.serial, ...args], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024,
  });
  if (adb('get-state').trim() !== 'device') throw new Error('Emulator is not ready');
  const installed = adb('shell', 'dumpsys', 'package', PACKAGE);
  if (!/\bDEBUGGABLE\b/.test(installed)) throw new Error('An isolated debuggable APK must be installed first');
  const samples = options.samples ?? 5;
  if (!Number.isInteger(samples) || samples < 3 || samples > 20) throw new Error('Use 3..20 samples');
  const model = adb('shell', 'getprop', 'ro.product.model').trim();
  const sdk = adb('shell', 'getprop', 'ro.build.version.sdk').trim();
  const size = [...adb('shell', 'wm', 'size').matchAll(/(\d+)x(\d+)/g)].at(-1);
  if (!size) throw new Error('Cannot determine screen size');
  const width = Number(size[1]), height = Number(size[2]);
  const timings = [];
  for (let i = 0; i < samples; i++) {
    adb('shell', 'am', 'force-stop', PACKAGE);
    timings.push(parseStartup(adb('shell', 'am', 'start', '-W', '-n', `${PACKAGE}/org.familymusic.client.MainActivity`,
      '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER')));
    await pause(1000);
  }
  const memoryBefore = adb('shell', 'dumpsys', 'meminfo', PACKAGE);
  const pss = text => { const match = text.match(/TOTAL PSS:\s*(\d+)/); return match ? Number(match[1]) : null; };
  let graphics = null;
  if (options.screen === 'library') {
    adb('shell', 'dumpsys', 'gfxinfo', PACKAGE, 'reset');
    for (let i = 0; i < 12; i++) {
      adb('shell', 'input', 'swipe', String(Math.round(width * .5)), String(Math.round(height * .7)),
        String(Math.round(width * .5)), String(Math.round(height * .3)), '350');
      await pause(250);
    }
    graphics = parseGraphics(adb('shell', 'dumpsys', 'gfxinfo', PACKAGE));
  }
  return { schema: 1, package: PACKAGE, model, sdk, version: installed.match(/versionName=([^\s]+)/)?.[1] || null,
    screen: options.screen, screen_verification: 'operator_declared', process_cold_start_ms: summarize(timings),
    pss_kib_before: pss(memoryBefore), pss_kib_after: pss(adb('shell', 'dumpsys', 'meminfo', PACKAGE)), graphics,
    limitations: ['TTID, not time until catalog or playback is ready', 'Filesystem and compilation caches are not reset',
      'Screen and fixture must be prepared by the operator', 'No playback, queue or offline performance measurement'] };
}

async function main() {
  const args = process.argv.slice(2), options = {};
  const allowed = new Map([['--serial', 'serial'], ['--screen', 'screen'], ['--samples', 'samples'], ['--adb', 'adb'], ['--output', 'output']]);
  for (let i = 0; i < args.length; i += 2) {
    if (!allowed.has(args[i]) || !args[i + 1]) throw new Error('Use --serial emulator-N --screen login|library [--samples 5] [--adb path] [--output path]');
    options[allowed.get(args[i])] = args[i + 1];
  }
  if (options.samples !== undefined) options.samples = Number(options.samples);
  const result = await runSmoke(options);
  const output = path.resolve(options.output || fileURLToPath(new URL('../build/performance-smoke.json', import.meta.url)));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ output, startup_ms: result.process_cold_start_ms, graphics: result.graphics }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
