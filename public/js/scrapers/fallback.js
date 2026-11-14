// Comot Scraper Fallback Layer — layered retry + source rotation.
// GNU General Public License v3.0 — (C) 2026 coflyn.
//
// Purpose: the upstream engine scrapes through third-party mirror sites
// (indown/snapsave/tikdownloader/ytmp3/...). When one of those goes down,
// the whole analyze fails. This layer wraps every platform scraper with:
//
//   1. N attempts per source (transient network / 5xx / timeout)
//   2. source rotation (source A fails -> source B -> source C)
//   3. mirror fallback (pure-browser resolvers in ./mirrors.js)
//   4. result normalization to the project standard shape
//
// It never throws: a total failure returns { status:false, message }.

import { setTikTokSource, setInstagramSource, setYouTubeSource } from "./index.js";

// ---------------------------------------------------------------------------
// Result shape helpers
// ---------------------------------------------------------------------------

const EMPTY_DOWNLOADS = [];

/**
 * Checks whether a scraper result is usable.
 * @param {any} res
 * @returns {boolean}
 */
export function isUsable(res) {
  if (!res || typeof res !== "object") return false;
  if (res.status !== true) return false;
  const r = res.result || res.data;
  if (!r) return false;
  const downloads = Array.isArray(r.downloads) ? r.downloads : EMPTY_DOWNLOADS;
  const hasDirect = downloads.some(
    (d) => d && typeof d.url === "string" && d.url.startsWith("http"),
  );
  return hasDirect || (typeof r.url === "string" && r.url.startsWith("http"));
}

/**
 * Normalizes any scraper result into the project standard shape.
 * @param {any} res
 * @param {string} sourceUrl
 * @returns {{status: boolean, result?: object, message?: string}}
 */
export function normalizeResult(res, sourceUrl) {
  if (!isUsable(res)) {
    return {
      status: false,
      message: (res && (res.message || res.error)) || "Scrape failed.",
    };
  }
  const r = res.result || res.data || {};
  const downloads = Array.isArray(r.downloads) && r.downloads.length
    ? r.downloads.filter((d) => d && d.url)
    : typeof r.url === "string"
      ? [{ type: r.type === "audio" ? "audio" : "video", quality: "Default", url: r.url }]
      : [];

  return {
    status: true,
    result: {
      title: r.title || r.filename || "Media File",
      author: r.author || r.uploader || "Creator",
      thumbnail: r.thumbnail || r.cover || "",
      duration: r.duration || "",
      type: r.type || "video",
      sourceUrl: r.sourceUrl || sourceUrl || "",
      downloads,
    },
  };
}

// ---------------------------------------------------------------------------
// Retry primitives
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Reads the configured attempt count from localStorage ("retry-3" / "retry-5").
 * @returns {number}
 */
export function getAttemptCount() {
  try {
    const raw = localStorage.getItem("mori_retry") || "retry-3";
    const n = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
    if (Number.isFinite(n) && n > 0 && n <= 10) return n;
  } catch (_) {}
  return 3;
}

/**
 * Reads whether automatic source rotation is enabled.
 * @returns {boolean}
 */
export function isAutoRotateEnabled() {
  try {
    return localStorage.getItem("mori_auto_rotate") !== "false";
  } catch (_) {
    return true;
  }
}

/**
 * Runs one attempt of a scraper function.
 * @param {() => Promise<any>} fn
 * @returns {Promise<{ok: boolean, res?: any, error?: Error}>}
 */
async function runAttempt(fn) {
  try {
    const res = await fn();
    if (isUsable(res)) return { ok: true, res };
    return { ok: false, res, error: new Error((res && res.message) || "empty result") };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Attempts a single source N times (setting the engine source beforehand).
 * @param {object} opts
 * @param {(src: string|null) => void} [opts.setSource]
 * @param {string} opts.source
 * @param {(src: string|null) => Promise<any>} opts.call
 * @param {number} [opts.attempts]
 * @param {number} [opts.backoffMs]
 * @returns {Promise<{ok: boolean, res?: any, error?: Error, source: string}>}
 */
export async function attemptSource({ setSource, source, call, attempts, backoffMs = 500 }) {
  const tries = attempts || getAttemptCount();
  let lastError = null;
  for (let i = 0; i < tries; i++) {
    try {
      if (typeof setSource === "function") setSource(source);
    } catch (_) {}
    const out = await runAttempt(() => call(source));
    if (out.ok) return { ok: true, res: out.res, source };
    lastError = out.error || lastError;
    if (i < tries - 1) await sleep(backoffMs * (i + 1));
  }
  return { ok: false, error: lastError, source };
}

/**
 * Layered scraper: tries each source in order, N attempts each, then mirrors.
 *
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} opts.platform - label for logging/toasts (e.g. "tiktok")
 * @param {(src: string|null) => void} [opts.setSource] - engine source setter
 * @param {(src: string|null) => Promise<any>} opts.call - engine scrape call
 * @param {Array<{name: string, scrape: (url: string) => Promise<any>}>} [opts.mirrors]
 * @param {string[]} [opts.sources] - ordered source list
 * @param {boolean} [opts.auto]
 * @returns {Promise<object>} standard result shape
 */
export async function scrapeLayered({
  url,
  platform = "media",
  setSource = null,
  call,
  mirrors = [],
  sources = [],
  auto = null,
}) {
  const maxRounds = getAttemptCount();
  const rotate = auto === null ? isAutoRotateEnabled() : !!auto;
  const errors = [];

  const orderedSources = rotate ? sources.slice() : sources.slice(0, 1);

  // Round-robin over sources first: one pass across A -> B -> C, then repeat
  // the whole rotation up to maxRounds times. A slow/down source never burns
  // the entire retry budget before its fallback gets a chance.
  for (let round = 0; round < maxRounds; round++) {
    for (const source of orderedSources) {
      try {
        if (typeof setSource === "function") setSource(source);
      } catch (_) {}
      const out = await runAttempt(() => call(source));
      if (out.ok) {
        const normalized = normalizeResult(out.res, url);
        if (normalized.status) {
          normalized.result.viaSource = source;
          normalized.result.viaAttempt = round + 1;
          return normalized;
        }
      } else {
        const msg = out.error ? out.error.message : "failed";
        if (!errors.includes(`${source}: ${msg}`)) errors.push(`${source}: ${msg}`);
      }
    }
    if (round < maxRounds - 1) await sleep(400 * (round + 1));
  }

  for (const mirror of mirrors) {
    try {
      const res = await mirror.scrape(url);
      const normalized = normalizeResult(res, url);
      if (normalized.status) {
        normalized.result.viaSource = mirror.name;
        normalized.result.viaAttempt = maxRounds + 1;
        return normalized;
      }
      errors.push(`${mirror.name}: ${(res && res.message) || "failed"}`);
    } catch (e) {
      errors.push(`${mirror.name}: ${e.message}`);
    }
  }

  return {
    status: false,
    message: `All ${platform} sources failed. ${errors.join(" | ")}`.slice(0, 400),
  };
}

export { setTikTokSource, setInstagramSource, setYouTubeSource };
