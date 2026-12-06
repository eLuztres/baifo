// The nightly sea post (#766): the day's waves, tides and moon as a poster per language, laid over one of four sea
// videos (by the sea's strength), then online on Baifo in its selección, where it replaces yesterday's.
//
// node scripts/daily-sea/make.mjs --sea sea.json [--out dir] [--publish]
// --publish needs UPLOADTHING_TOKEN, DAILY_SEA_SECRET and DAILY_SEA_SITE (the shop's address). Logs stay short: the repo is public.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { UTApi, UTFile } from 'uploadthing/server';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const TEXTS = JSON.parse(readFileSync(path.join(HERE, 'texts.json'), 'utf8'));
const LOCALES = ['es', 'en', 'it', 'fr', 'de'];
const SHOP_ZONE = 'Atlantic/Canary';
// Fuerteventura, for sunrise and sunset.
const PLACE = { lat: 28.45, lon: -13.87 };
const DAY_MS = 86_400_000;

const { values: args } = parseArgs({ options: { sea: { type: 'string' }, out: { type: 'string' }, publish: { type: 'boolean', default: false } } });
const sea = JSON.parse(readFileSync(args.sea, 'utf8'));
const out = args.out ?? mkdtempSync(path.join(tmpdir(), 'daily-sea-'));
mkdirSync(out, { recursive: true });

/** Midnight of the day in the Canaries, as a Date. */
function shopMidnight(day) {
  const utcMidnight = new Date(`${day}T00:00:00Z`);
  // Both read in the machine's own zone, so their difference is the shop's offset.
  const asUtc = new Date(utcMidnight.toLocaleString('en-US', { timeZone: 'UTC' }));
  const shown = new Date(utcMidnight.toLocaleString('en-US', { timeZone: SHOP_ZONE }));
  return new Date(utcMidnight.getTime() - (shown.getTime() - asUtc.getTime()));
}

// ── The moon tonight and its next main phase ───────────────────────────────────────────────
const SYNODIC = 29.530588853;
const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
// One quarter past the next new moon too, for the last half day of a cycle.
const MAIN_AGES = [0, 7.38, 14.77, 22.15, 29.53, 36.91];
const litAt = (age) => (1 - Math.cos((2 * Math.PI * age) / SYNODIC)) / 2;

function moonOf(midnight) {
  const evening = new Date(midnight.getTime() + 21 * 3_600_000);
  const age = (((evening.getTime() - NEW_MOON) / DAY_MS) % SYNODIC + SYNODIC) % SYNODIC;
  const index = MAIN_AGES.findIndex((mainAge) => mainAge > age + 0.5);
  return { age, lit: litAt(age), waxing: age < 14.77, next: { phase: index % 4, lit: litAt(MAIN_AGES[index]), waxing: MAIN_AGES[index] % SYNODIC < 14.77, at: new Date(evening.getTime() + (MAIN_AGES[index] - age) * DAY_MS) } };
}

// ── Sunrise and sunset (NOAA's approximation), as hours after the day's midnight ─────────────────────
function sunOf(day, midnight) {
  const dayStart = Date.parse(`${day}T00:00:00Z`);
  const g = ((2 * Math.PI) / 365) * Math.round((dayStart - Date.UTC(new Date(dayStart).getUTCFullYear(), 0, 1)) / DAY_MS);
  const equation = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const declination = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const rad = Math.PI / 180;
  const hourAngle = Math.acos(Math.cos(90.833 * rad) / (Math.cos(PLACE.lat * rad) * Math.cos(declination)) - Math.tan(PLACE.lat * rad) * Math.tan(declination)) / rad;
  // The formula gives minutes after midnight UTC of that date.
  const hoursAfterMidnight = (minutesUtc) => (dayStart + minutesUtc * 60_000 - midnight.getTime()) / 3_600_000;
  return { rise: hoursAfterMidnight(720 - 4 * (PLACE.lon + hourAngle) - equation), set: hoursAfterMidnight(720 - 4 * (PLACE.lon - hourAngle) - equation) };
}

const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key]);

/** The listing's title, short title and description in one language, from what the poster shows. */
function listingTexts(locale, shown, moon) {
  const t = TEXTS[locale];
  const decimal = (n) => new Intl.NumberFormat(t.dateLocale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  const metres = (v) => `${v < 0 ? '−' : ''}${decimal(Math.abs(v))} m`;
  const clock = (time) => { const [h, m] = time.split(':'); return fill(t.time, { h, m }); };
  const values = { height: decimal(sea.height), from: t.from[Math.round(sea.dir / 45) % 8], level: t.levels[shown.level], kj: shown.kj, period: t.periods[shown.periodZone], seconds: sea.period };
  const tides = shown.tides.map((tide) => fill(t.listingTide, { kind: tide.isHigh ? t.high : t.low, time: clock(tide.time), height: metres(tide.lv) })).join(', ');
  const when = moonWhen(locale, moon.next.at);
  const description = [
    fill(t.listingWaves, values),
    tides && fill(t.listingTides, { tides }),
    // German nouns keep their capital; elsewhere a phase is a common noun after the colon.
    fill(t.listingMoon, { phase: locale === 'de' ? t.phases[shown.tonight] : t.phases[shown.tonight].toLocaleLowerCase(t.dateLocale), lit: Math.round(moon.lit * 100), next: t.mainPhases[moon.next.phase], when }),
    t.listingData,
  ].filter(Boolean).join('\n');
  return { title: fill(t.listingTitle, values), short: t.listingShort, description };
}

const moonWhen = (locale, date) => {
  const { dateLocale } = TEXTS[locale];
  const weekday = date.toLocaleDateString(dateLocale, { weekday: 'long', timeZone: SHOP_ZONE });
  const day = date.toLocaleDateString(dateLocale, { day: 'numeric', timeZone: SHOP_ZONE });
  return `${weekday} ${day}${locale === 'de' ? '.' : ''}`;
};

// ── The posters ──────────────────────────────────────────────────────────────────────────────────────
const template = readFileSync(path.join(HERE, 'poster.html'), 'utf8');
const island = readFileSync(path.join(ROOT, 'public/brand/island.svg'), 'utf8').match(/ d="([^"]+)"/)[1];
copyFileSync(path.join(ROOT, 'public/brand/display.woff2'), path.join(out, 'display.woff2'));
const midnight = shopMidnight(sea.day);
const moon = moonOf(midnight);
const sun = sunOf(sea.day, midnight);

if (args.publish && (await isOnlineAlready())) {
  console.log('Today\'s sea post is online already');
  process.exit(0);
}

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: 1080, height: 1440 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error));

/** One poster page: 'poster' the whole picture, 'layer' everything but the sea window, 'overlay' the moon and its words. */
async function render(locale, mode, file, options) {
  const t = TEXTS[locale];
  const data = {
    mode, locale: t.dateLocale, t,
    date: midnight.toLocaleDateString(t.dateLocale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: SHOP_ZONE }),
    height: sea.height, period: sea.period, dir: sea.dir, tides: sea.tides, sun,
    moon: { age: moon.age, lit: moon.lit, waxing: moon.waxing, next: { phase: moon.next.phase, lit: moon.next.lit, waxing: moon.next.waxing, when: moonWhen(locale, moon.next.at) } },
  };
  const html = path.join(out, `${locale}-${mode}.html`);
  // The island's outline is a plain path; JSON keeps the data safe inside the script.
  writeFileSync(html, template.replace('__DATA__', JSON.stringify(data)).replace('__ISLAND__', island));
  await page.goto(`file://${html}`);
  await page.evaluate(() => document.fonts.ready);
  if (pageErrors.length > 0) throw pageErrors[0];
  await page.screenshot({ path: path.join(out, file), ...options });
  return page.evaluate(() => window.sea);
}

const files = [];
let shown;
for (const locale of LOCALES) {
  shown = await render(locale, 'poster', `${locale}.jpg`, { type: 'jpeg', quality: 88 });
  await render(locale, 'layer', `${locale}-layer.png`, { omitBackground: true });
  await render(locale, 'overlay', `${locale}-overlay.png`, { omitBackground: true });
  const video = path.join(out, `${locale}.mp4`);
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', path.join(HERE, 'clips', `${shown.level}.mp4`),
    '-loop', '1', '-i', path.join(out, `${locale}-layer.png`), '-loop', '1', '-i', path.join(out, `${locale}-overlay.png`),
    '-filter_complex', 'color=c=0xF4EDE1:s=1080x1440:r=24[paper];[paper][0:v]overlay=72:220:shortest=1[sea];[sea][1:v]overlay=0:0[poster];[poster][2:v]overlay=0:0,format=yuv420p[v]',
    '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-crf', '23', '-preset', 'medium', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-shortest', video,
  ]);
  files.push({ locale, video, still: path.join(out, `${locale}.jpg`) });
}
await browser.close();
const texts = Object.fromEntries(LOCALES.map((locale) => [locale, listingTexts(locale, shown, moon)]));
writeFileSync(path.join(out, 'texts.json'), JSON.stringify(texts, null, 2));
console.log('Posters and videos made');

if (args.publish) {
  // Only the message: errors can carry request details, and the logs are public.
  await publish().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

function endpoint() {
  const site = process.env.DAILY_SEA_SITE?.replace(/\/$/, '');
  if (!site || !process.env.DAILY_SEA_SECRET) throw new Error('DAILY_SEA_SITE and DAILY_SEA_SECRET are needed');
  // A redirect (baifo.es → www) would drop the secret: give the exact address.
  return { url: `${site}/api/daily-sea`, init: { redirect: 'error', headers: { authorization: `Bearer ${process.env.DAILY_SEA_SECRET}`, 'content-type': 'application/json' } } };
}

async function isOnlineAlready() {
  const { url, init } = endpoint();
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`Check failed: http ${response.status}`);
  return (await response.json()).done === true;
}

// Answers that say for sure nothing of this run went online.
const REFUSALS = ['invalid', 'exists', 'no-selection'];

async function publish() {
  const { url, init } = endpoint();
  const utapi = new UTApi();
  const uploads = await utapi.uploadFiles(files.flatMap(({ locale, video, still }) => [
    new UTFile([readFileSync(video)], `sea-${sea.day}-${locale}.mp4`, { type: 'video/mp4' }),
    new UTFile([readFileSync(still)], `sea-${sea.day}-${locale}.jpg`, { type: 'image/jpeg' }),
  ]));
  const keys = uploads.flatMap((upload) => (upload.data ? [upload.data.key] : []));
  const outcome = await sendPost(url, init, uploads).catch((error) => ({ status: error.message }));
  if (outcome.status === 'published') return console.log(`Published; earlier posts deleted: ${outcome.deleted}`);
  // After a cut-off answer the post may be online with these files: then they stay.
  const isOffline = REFUSALS.includes(outcome.status) || !(await isOnlineAlready().catch(() => true));
  if (isOffline && keys.length > 0) await utapi.deleteFiles(keys).catch(() => console.error('Uploaded files not deleted'));
  throw new Error(`Not published: ${outcome.status}`);
}

async function sendPost(url, init, uploads) {
  if (uploads.some((upload) => !upload.data)) return { status: 'upload failed' };
  const media = files.map(({ locale }, index) => ({ locale, video: uploads[2 * index].data.ufsUrl, still: uploads[2 * index + 1].data.ufsUrl }));
  const response = await fetch(url, { ...init, method: 'POST', body: JSON.stringify({ texts, media }) });
  return response.json().catch(() => ({ status: `http ${response.status}` }));
}
