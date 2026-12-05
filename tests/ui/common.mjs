// Shared bits for MiTu's browser tests: find Chrome, count checks, keep screenshots in tests/ui/out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
fs.mkdirSync(OUT, { recursive: true });
/** A file in tests/ui/out (screenshots, downloads, small test files). */
export const out = (name) => path.join(OUT, name);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROMES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/** Headless Chrome, the one already on the machine (puppeteer-core downloads nothing). */
export function launch() {
  const executablePath = CHROMES.find((p) => p && fs.existsSync(p));
  if (!executablePath) throw new Error('Chrome not found: set CHROME_PATH to the Chrome or Chromium program');
  return puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
}

/** check(name, ok, extra) prints PASS or FAIL; done() prints the total and ends the run (exit 1 on any FAIL). */
export function checks(title) {
  const results = [];
  console.log(`\n== ${title}`);
  const check = (name, ok, extra = '') => {
    results.push({ name, ok: !!ok });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  -- ${extra}` : ''}`);
  };
  const done = () => {
    const failed = results.filter((r) => !r.ok);
    console.log(`${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
  };
  return { check, done };
}
