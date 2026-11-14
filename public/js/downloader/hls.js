/**
 * Comot — HLS (m3u8) stream downloader (browser).
 *
 * Copyright (C) 2026 coflyn
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The in-app sniffer already discovers `.m3u8` manifests, but the plain
 * byte downloader cannot consume one: fetching a manifest only yields a
 * few KB of text. This module resolves the manifest into its media
 * segments, downloads them concurrently and concatenates them into a
 * single MPEG-TS file that every player can open.
 *
 * Scope: unencrypted HLS (master + media playlists, absolute and
 * relative segment URLs, byte-range-less segments). AES-128 and fMP4
 * (`#EXT-X-MAP`/`.m4s`) manifests are detected and refused with a clear
 * message rather than producing a corrupt file.
 */

import { scraperFetch } from "../scrapers/httpHelper.js";

const DEFAULT_CONCURRENCY = 5;
const MAX_SEGMENT_RETRY = 3;
const RETRY_BACKOFF_MS = [300, 800, 1600];

/** True when the URL looks like an HLS manifest. */
export function isHlsUrl(url) {
  if (!url || typeof url !== "string") return false;
  const clean = url.split("#")[0];
  return /\.m3u8(?:$|\?)/i.test(clean) || /\/manifest\(format=m3u8/i.test(clean);
}

/**
 * True when the body text is really a playlist rather than an HTML
 * error page that merely happens to sit behind a .m3u8 URL.
 */
export function looksLikeManifest(text) {
  return typeof text === "string" && /^\s*#EXTM3U/.test(text);
}

function resolveUrl(relative, base) {
  try {
    return new URL(relative, base).toString();
  } catch (_) {
    return relative;
  }
}

function absolutize(uri, base) {
  if (!uri) return uri;
  if (/^https?:\/\//i.test(uri)) return uri;
  if (uri.startsWith("//")) {
    const scheme = (base.match(/^https?:/i) || ["https:"])[0];
    return `${scheme}${uri}`;
  }
  return resolveUrl(uri, base);
}

function parseAttributes(line) {
  const attrs = {};
  const body = line.slice(line.indexOf(":") + 1);
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    attrs[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return attrs;
}

/**
 * Parse an m3u8 document.
 * Returns { master, variants, segments, duration, encrypted, fmp4 }.
 * Variants: [{ url, bandwidth, resolution }]. Segments: [absolute URL].
 */
export function parseM3u8(text, baseUrl) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const variants = [];
  const segments = [];
  let duration = 0;
  let encrypted = false;
  let fmp4 = false;
  let pendingStreamInfo = null;
  let pendingSegmentDuration = null;

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF")) {
      const attrs = parseAttributes(line);
      pendingStreamInfo = {
        bandwidth: parseInt(attrs.BANDWIDTH || "0", 10) || 0,
        resolution: attrs.RESOLUTION || "",
      };
      continue;
    }

    if (line.startsWith("#EXT-X-KEY")) {
      const attrs = parseAttributes(line);
      // METHOD=NONE means the key tag is merely turned off.
      if (attrs.METHOD && attrs.METHOD.toUpperCase() !== "NONE") {
        encrypted = true;
      }
      continue;
    }

    if (line.startsWith("#EXT-X-MAP")) {
      fmp4 = true;
      continue;
    }

    if (line.startsWith("#EXTINF")) {
      const value = parseFloat(line.slice(line.indexOf(":") + 1));
      if (!Number.isNaN(value)) pendingSegmentDuration = value;
      continue;
    }

    if (line.startsWith("#")) continue; // other tags carry no URL

    // Non-comment line => URI (variant playlist or segment).
    if (pendingStreamInfo) {
      variants.push({
        url: absolutize(line, baseUrl),
        bandwidth: pendingStreamInfo.bandwidth,
        resolution: pendingStreamInfo.resolution,
      });
      pendingStreamInfo = null;
    } else {
      segments.push(absolutize(line, baseUrl));
      if (pendingSegmentDuration != null) {
        duration += pendingSegmentDuration;
        pendingSegmentDuration = null;
      }
    }
  }

  return {
    master: variants.length > 0 && segments.length === 0,
    variants,
    segments,
    duration,
    encrypted,
    fmp4,
  };
}

/** Pick the highest-bandwidth variant, keeping resolution as a tiebreak. */
export function selectVariant(variants) {
  if (!variants || variants.length === 0) return null;
  return variants.reduce((best, v) => {
    if (!best) return v;
    if (v.bandwidth !== best.bandwidth) return v.bandwidth > best.bandwidth ? v : best;
    const resOf = (x) => {
      const m = (x.resolution || "").match(/^(\d+)x(\d+)$/);
      return m ? parseInt(m[2], 10) : 0;
    };
    return resOf(v) > resOf(best) ? v : best;
  }, null);
}

async function fetchText(url) {
  const res = await scraperFetch({
    url,
    method: "GET",
    rawResponse: true,
    parseJson: false,
  });
  if (!res) throw new Error("Empty response from manifest.");
  const status = res.status || 0;
  if (status && status >= 400) {
    throw new Error(`Manifest request failed (HTTP ${status}).`);
  }
  const data = res.data;
  if (typeof data !== "string") throw new Error("Manifest body could not be read.");
  return data;
}

async function fetchBytes(url) {
  const res = await scraperFetch({
    url,
    method: "GET",
    rawResponse: true,
    parseJson: false,
    responseType: "arraybuffer",
  });
  if (!res) throw new Error("Empty segment response.");
  const status = res.status || 0;
  if (status && status >= 400) throw new Error(`Segment HTTP ${status}.`);

  const data = res.data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data instanceof Uint8Array) return data;
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  if (typeof data === "string") {
    const buf = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) buf[i] = data.charCodeAt(i) & 0xff;
    return buf;
  }
  throw new Error("Unsupported segment payload.");
}

async function withRetry(fn, label) {
  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_SEGMENT_RETRY; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_SEGMENT_RETRY) {
        const wait = RETRY_BACKOFF_MS[attempt] ?? 1600;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw new Error(`${label} failed after ${MAX_SEGMENT_RETRY + 1} attempts: ${lastErr?.message || lastErr}`);
}

/**
 * Download every segment of an HLS stream and concatenate them in order.
 *
 * @param {string} manifestUrl
 * @param {(info: {phase:string, done:number, total:number, bytes:number}) => void} [onProgress]
 * @returns {Promise<{blob: Blob, mime: string, extension: string, segmentCount:number,
 *                    bytes:number, duration:number, variant:string}>}
 */
export async function downloadHls(manifestUrl, onProgress = () => {}) {
  if (!isHlsUrl(manifestUrl)) {
    throw new Error("Not an m3u8 manifest URL.");
  }

  onProgress({ phase: "manifest", done: 0, total: 1, bytes: 0 });
  let text = await withRetry(() => fetchText(manifestUrl), "Manifest");
  if (!looksLikeManifest(text)) {
    throw new Error(
      "URL did not return an m3u8 playlist (blocked or HTML challenge page).",
    );
  }

  let parsed = parseM3u8(text, manifestUrl);
  let variantLabel = "direct";

  // Master playlist => choose the best variant and fetch the media list.
  if (parsed.master) {
    const best = selectVariant(parsed.variants);
    if (!best) throw new Error("Master playlist had no usable variant.");
    variantLabel = best.resolution || `${best.bandwidth || "?"} bps`;
    onProgress({ phase: "variant", done: 0, total: 1, bytes: 0 });
    text = await withRetry(() => fetchText(best.url), "Variant manifest");
    parsed = parseM3u8(text, best.url);
  }

  if (parsed.encrypted) {
    throw new Error("This stream is AES-128 encrypted; unsupported.");
  }
  if (parsed.fmp4) {
    throw new Error("This stream uses fMP4 segments; unsupported.");
  }
  if (parsed.segments.length === 0) {
    throw new Error("No media segments found in playlist.");
  }

  const total = parsed.segments.length;
  const chunks = new Array(total);
  let bytes = 0;
  let done = 0;

  // Sliding-window worker pool: at most DEFAULT_CONCURRENCY in flight,
  // results stored by index so ordering survives any completion order.
  let next = 0;
  const workers = Array.from(
    { length: Math.min(DEFAULT_CONCURRENCY, total) },
    async () => {
      while (next < total) {
        const idx = next++;
        const segUrl = parsed.segments[idx];
        const buf = await withRetry(
          () => fetchBytes(segUrl),
          `Segment ${idx + 1}/${total}`,
        );
        chunks[idx] = buf;
        bytes += buf.length;
        done++;
        onProgress({ phase: "segments", done, total, bytes });
      }
    },
  );
  await Promise.all(workers);

  const blob = new Blob(chunks, { type: "video/mp2t" });
  return {
    blob,
    mime: "video/mp2t",
    extension: "ts",
    segmentCount: total,
    bytes,
    duration: parsed.duration,
    variant: variantLabel,
  };
}

/**
 * Fetch an HLS stream and hand the assembled file to the browser as a
 * download. Returns {success, bytes, segmentCount, duration} or
 * {success:false, error}.
 */
export async function downloadHlsToFile(manifestUrl, fileName, onProgress = () => {}) {
  try {
    const out = await downloadHls(manifestUrl, onProgress);
    const base = (fileName || "stream").replace(/\.(ts|mp4|m3u8)$/i, "");
    const safeName = `${base}.${out.extension}`;
    const blobUrl = URL.createObjectURL(out.blob);
    try {
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    }
    return {
      success: true,
      fileName: safeName,
      bytes: out.bytes,
      segmentCount: out.segmentCount,
      duration: out.duration,
      variant: out.variant,
    };
  } catch (err) {
    return { success: false, error: err?.message || String(err) };
  }
}
