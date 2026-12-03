/**
 * Opens the game in headless Chrome (or Edge) for the test scripts: starts the
 * Vite dev server (or opens the standalone page from disk), launches the
 * browser, talks to it over the DevTools protocol and waits for the game to
 * boot. Set CHROME=/path/to/browser if it isn't found.
 */
import { createServer } from 'vite';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const candidates = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

/**
 * How many of the PC's logical processors a test browser may use (BP_TEST_CORES, 4 unless
 * set): never all of them. A headless run draws in software, on as many threads as there
 * are processors, and has frozen the PC it ran on.
 */
const CORES = Math.max(1, Math.round(Number(process.env.BP_TEST_CORES) || 4));

/**
 * Keeps a test browser and every process it starts on CORES processors at below-normal
 * priority, for as long as it runs (Windows). Setting this once on the browser isn't
 * enough: Chrome starts its GPU process, the one that does the software drawing, at
 * above-normal priority on every processor whatever its own limits are (measured: 7 of
 * 12 processors busy for a whole run). So a watcher looks the tree over, often while the
 * browser starts and every few seconds after (the GPU process is started again if it
 * dies). It never widens what this process was given: of the processors this one may use,
 * the last CORES; and idle priority stays idle.
 */
export function confineTree(pid) {
  if (process.platform !== 'win32' || !pid) return null;
  const script = [
    `$root = ${pid}; $me = ${process.pid}; $cores = ${CORES}`,
    '$mine = Get-Process -Id $me',
    '$own = [int64]$mine.ProcessorAffinity',
    "$prio = if ($mine.PriorityClass -eq 'Idle') { 'Idle' } else { 'BelowNormal' }",
    '$mask = [int64]0; $n = 0',
    'for ($i = 62; $i -ge 0 -and $n -lt $cores; $i--) { $b = [int64]1 -shl $i; if ($own -band $b) { $mask = $mask -bor $b; $n++ } }',
    '$turn = 0',
    'while (Get-Process -Id $root -ErrorAction SilentlyContinue) {',
    '  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId',
    '  $ids = New-Object System.Collections.Generic.HashSet[int]',
    '  [void]$ids.Add($root)',
    '  do { $grew = $false; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $grew = $true } } } while ($grew)',
    '  foreach ($id in $ids) {',
    '    try {',
    '      $p = Get-Process -Id $id -ErrorAction Stop',
    '      if ([int64]$p.ProcessorAffinity -ne $mask) { $p.ProcessorAffinity = [IntPtr]$mask }',
    '      if ($p.PriorityClass -ne $prio) { $p.PriorityClass = $prio }',
    '    } catch {}',
    '  }',
    '  $turn++',
    '  if ($turn -lt 20) { Start-Sleep -Milliseconds 250 } else { Start-Sleep -Seconds 4 }',
    '}',
  ].join('\n');
  // (encoded: a script of several lines with quotes in it doesn't survive a command line otherwise)
  const w = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
  w.on('error', () => {});
  w.unref();
  return w;
}

/**
 * requestAnimationFrame held to a display refreshing `hz` times a second: a
 * frame that overruns waits for the next refresh, as in a browser on a screen.
 * (Headless Chrome otherwise runs frames as fast as it can.)
 */
const vsync = (hz) => `(() => {
  const T = 1000 / ${hz};
  const origin = performance.now();
  window.requestAnimationFrame = (cb) => {
    const now = performance.now();
    const tick = origin + Math.ceil((now - origin + 0.5) / T) * T;
    setTimeout(() => {
      while (performance.now() < tick);
      cb(tick);
    }, Math.max(0, tick - now - 3));
    return 1;
  };
})();`;

/**
 * @param {{ width?: number, height?: number, phone?: boolean, still?: boolean, gpu?: boolean, vsync?: number, query?: string, file?: string, args?: string[], init?: string }} opts
 *   phone: emulate a 390x844 touch phone
 *   still: the game's real-time loop never runs, not even while the page loads
 *     (how many steps it takes then depends on the machine, and the physics
 *     world keeps that history), so a seeded run replays exactly
 *   gpu: draw on the machine's graphics card rather than in software
 *   vsync: hold frames to a display of this refresh rate (Hz)
 *   query: added to the page's URL (e.g. 'nosimd')
 *   file: open this page from disk instead (the standalone build: see standalone.mjs)
 *   args: more command-line switches for the browser
 *   init: a script to run in the page before its own
 */
export async function openGame(opts = {}) {
  const browser = candidates.find((p) => existsSync(p));
  if (!browser) throw new Error('No Chrome or Edge found. Set CHROME=/path/to/chrome and try again.');
  // (no file watching or hot reload: editing the source mid-run mustn't reload the page under the tests)
  let server = null;
  let url;
  if (opts.file) {
    if (!existsSync(opts.file)) throw new Error(`${opts.file} not found`);
    url = pathToFileURL(resolve(opts.file)).href;
  } else {
    server = await createServer({ server: { port: 0, strictPort: false, hmr: false, watch: null }, logLevel: 'error' });
    await server.listen();
    url = server.resolvedUrls.local[0];
  }
  const profile = mkdtempSync(join(tmpdir(), 'bp-test-'));
  const proc = spawn(browser, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', ...(opts.gpu ? ['--use-angle=default', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    '--autoplay-policy=no-user-gesture-required', `--window-size=${opts.width ?? 1280},${opts.height ?? 800}`, ...(opts.args ?? []), 'about:blank',
  ], { stdio: 'ignore' });
  const watcher = confineTree(proc.pid);
  let ws;
  const exited = new Promise((res) => proc.once('exit', res));
  const close = async () => {
    try {
      ws?.close();
    } catch {}
    // (on Windows, the whole tree: a renderer stuck in a test outlived its browser and kept the profile)
    if (process.platform === 'win32' && proc.pid) spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill();
    try {
      watcher?.kill();
    } catch {}
    await server?.close();
    // (its profile goes once the browser is gone: deleted while its helpers still hold files, it
    // failed quietly on Windows, and a day's runs left 1.5 GB of profiles behind in the temp folder)
    await Promise.race([exited, sleep(5000)]);
    await sleep(300);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
      console.warn(`Couldn't delete the test browser's profile ${profile}: ${e.message}`);
    }
  };
  try {
    // the browser writes its debugging port into the profile once it is up
    const portFile = join(profile, 'DevToolsActivePort');
    let port = null;
    for (let i = 0; i < 150 && !port; i++) {
      await sleep(100);
      if (existsSync(portFile)) port = readFileSync(portFile, 'utf8').split('\n')[0].trim() || null;
    }
    if (!port) throw new Error('browser did not start');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = targets.find((t) => t.type === 'page');
    if (!target) throw new Error('no page in the browser');

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    let nextId = 1;
    const pending = new Map();
    const errors = [];
    /** Handlers of DevTools protocol events, by method (see on()). */
    const listeners = new Map();
    // (a page erroring every frame would fill memory: the first 50, then a count)
    let more = 0;
    const note = (e) => {
      if (errors.length < 50) errors.push(e);
      else errors[49] = `...and ${++more} more`;
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        note(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        note(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
      if (msg.method) listeners.get(msg.method)?.(msg.params);
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
    // (Chrome's own timeout only stops a script running; a promise that never settles is
    // given up here, so a run that hangs ends, and closes the browser, rather than spin on)
    const evaluate = async (expression, timeout = 30000) => {
      let timer;
      const r = await Promise.race([
        send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout }),
        new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(`no answer from the page in ${Math.round(timeout / 1000)} s`)), timeout + 5000))),
      ]).finally(() => clearTimeout(timer));
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };

    await send('Runtime.enable');
    await send('Page.enable');
    if (opts.phone) {
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    }
    if (opts.init) await send('Page.addScriptToEvaluateOnNewDocument', { source: opts.init });
    if (opts.still) await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.requestAnimationFrame = () => 0;' });
    else if (opts.vsync) await send('Page.addScriptToEvaluateOnNewDocument', { source: vsync(opts.vsync) });
    await send('Page.navigate', { url: opts.query ? `${url}?${opts.query}` : url });
    // wait for the game to boot (physics WASM, sprites, sounds' manifest)
    let ready = false;
    for (let i = 0; i < 600 && !ready; i++) {
      await sleep(100);
      ready = await evaluate('!!(window.bp && window.bp.selftest)').catch(() => false);
    }
    if (!ready) {
      // (where it got to: the loading screen's step)
      const step = await evaluate(`document.querySelector('#loading .ld-step')?.textContent ?? document.body.innerText.slice(0, 200)`).catch((e) => String(e));
      throw new Error(`the game did not start (${step})${errors.length ? ': ' + errors.join('; ') : ''}`);
    }
    /** Calls `fn` with the params of each DevTools protocol event `method` (one handler a method). */
    const on = (method, fn) => listeners.set(method, fn);
    return { send, evaluate, on, errors, close, browser: browser.split(/[\\/]/).pop() };
  } catch (e) {
    await close();
    throw e;
  }
}
