import createError from 'http-errors';
import puppeteer, { type Browser } from 'puppeteer-core';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

/**
 * HTML → PDF, through a headless Chromium kept alive between renders.
 *
 * The seam every document type renders through — PO and PI today, and the nine other papers
 * that are raster screenshots in the browser right now (NCR and CAPA reports, delivery
 * challan, return note, discrepancy report, shipment documents). One engine serves them all
 * because they are already authored in HTML and CSS; a second layout language would mean
 * authoring each of them twice.
 *
 * `puppeteer-core` bundles no browser — the executable comes from `CHROMIUM_PATH`, which the
 * Dockerfile points at Debian's `chromium`. Unconfigured, every render 503s and the rest of the
 * server is unaffected: a missing browser is an unavailable feature, not a failed boot.
 *
 * ## Why a pooled browser rather than one per render
 *
 * Chromium takes 1–2 seconds to start. Launching per render puts that on every download, and
 * under any concurrency it also puts several hundred MB of RSS on the box at once. One browser,
 * many short-lived PAGES, is the usual shape: a page is cheap, and closing it in `finally`
 * returns the memory.
 *
 * The browser is created lazily on the first render — so a deployment that never generates a PDF
 * never starts a browser — and re-created if it dies. `browser.connected` is the check that
 * matters: a Chromium killed by the OOM killer leaves a handle that looks fine until the next
 * call hangs.
 */

/**
 * The flags, and why each one is here.
 *
 *   --no-sandbox / --disable-setuid-sandbox
 *     The image runs as the unprivileged `node` user, where Chrome's sandbox cannot initialise.
 *     Acceptable ONLY because every page we render is a template of ours; see env.ts.
 *   --disable-dev-shm-usage
 *     Docker gives /dev/shm 64 MB by default, and Chromium writes its renderer heap there —
 *     a long BOM crashes the tab with no error a caller can read. This moves it to /tmp.
 *   --font-render-hinting=none
 *     Hinting varies with the host's font config, so without it the same document measures
 *     differently on a developer's machine and in the image, and a table that fits on one
 *     spills to a second page on the other.
 */
const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--font-render-hinting=none',
];

let browserPromise: Promise<Browser> | null = null;

const launch = async (): Promise<Browser> => {
  const executablePath = env.pdf.chromiumPath;
  if (!executablePath) {
    throw createError(503, 'PDF rendering is not configured on this deployment', {
      code: 'PDF_RENDERER_UNAVAILABLE',
    });
  }

  const browser = await puppeteer.launch({
    executablePath,
    args: LAUNCH_ARGS,
    headless: true,
    // Puppeteer's own default is 30s; pinning it to ours keeps one knob for "a render is stuck".
    timeout: env.pdf.timeoutMs,
  });

  // A browser that dies — OOM, a crash, the container reaping it — must not leave a handle the
  // next render waits on for ever. Clearing the promise here means the next call relaunches.
  browser.once('disconnected', () => {
    browserPromise = null;
    logger.warn('chromium disconnected; the next render will relaunch it');
  });

  logger.info({ executablePath }, 'chromium launched for pdf rendering');
  return browser;
};

/**
 * The shared browser, launched on first use.
 *
 * The PROMISE is cached rather than the browser, so two renders arriving together share one
 * launch instead of racing into two. A failed launch clears the cache so the next request tries
 * again rather than inheriting the rejection for the life of the process.
 */
const getBrowser = async (): Promise<Browser> => {
  const existing = browserPromise;
  if (existing) {
    const browser = await existing.catch(() => null);
    if (browser?.connected) return browser;
    browserPromise = null;
  }

  const started = launch();
  browserPromise = started;
  try {
    return await started;
  } catch (err) {
    if (browserPromise === started) browserPromise = null;
    throw err;
  }
};

/**
 * Render one self-contained HTML document to a PDF buffer.
 *
 * `waitUntil: 'load'` rather than `networkidle0`: the templates embed everything they need, so
 * there is no network to go idle, and waiting for idle would add a fixed 500 ms to every render
 * for nothing. If a template ever gains a remote asset, this is the line that has to change —
 * and the better answer would be to inline the asset instead.
 *
 * `printBackground` is on because the sheets rule and shade their own borders; without it the
 * PDF comes out as unruled text.
 */
export const renderHtmlToPdf = async (html: string): Promise<Buffer> => {
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    page.setDefaultTimeout(env.pdf.timeoutMs);
    await page.setContent(html, { waitUntil: 'load', timeout: env.pdf.timeoutMs });
    // Embedded `@font-face` fonts can still be decoding when `load` fires. Printing then would set
    // the text in a fallback font, and a template that measures its own layout (the GRN label's
    // fit-to-sticker) would measure the wrong one. A string, because this code is not compiled
    // with the DOM types.
    await page.evaluate('document.fonts.ready.then(() => true)');
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      // The template owns its margins through `@page`, so Chrome must not add its own on top.
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
      preferCSSPageSize: true,
      timeout: env.pdf.timeoutMs,
    });
    return Buffer.from(pdf);
  } finally {
    // Always, including on a thrown render: a leaked page is a leaked renderer process, and
    // enough of them take the container down long after the request that caused it has gone.
    await page.close().catch(() => undefined);
  }
};

/**
 * Close the shared browser — called from the server's shutdown path so a redeploy does not leave
 * a Chromium behind. Safe to call when none was ever launched.
 */
export const closePdfRenderer = async (): Promise<void> => {
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  const browser = await pending.catch(() => null);
  await browser?.close().catch(() => undefined);
};
