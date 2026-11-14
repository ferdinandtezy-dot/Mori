// Comot Scraper Mirrors — pure-browser fallback resolvers (no bundler, no node deps).
// GNU General Public License v3.0 — (C) 2026 coflyn.
//
// Ported from the node/axios+cheerio reference implementations to the project's
// scraperFetch helper + regex/DOMParser. Every export is async (url) -> project
// standard result shape:
//   { status:true, result:{ title, thumbnail, downloads:[{type,url,quality?}], sourceUrl } }
//   { status:false, message }

import { scraperFetch } from "./httpHelper.js";
import {
  CHROME_UA,
  CHROME_DESKTOP_UA,
  SAFARI_MOBILE_UA,
  serializeData,
  getCookiesFromHeaders,
} from "../utils/http.js";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

// Parse an HTML string into a Document. Returns null when DOMParser is absent
// (e.g. a stripped JS engine) so callers can fall back to regex scanning.
function parseHTML(html) {
  try {
    if (typeof DOMParser === "undefined") return null;
    return new DOMParser().parseFromString(html || "", "text/html");
  } catch (_) {
    return null;
  }
}

// Extracts and normalizes a clean URL from arbitrary share text.
function extractCleanUrl(text) {
  if (!text || typeof text !== "string") return "";
  const match = text.match(/https?:\/\/[^\s]+/i);
  let clean = match ? match[0] : text.trim();
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
    clean = "https://" + clean;
  }
  return clean;
}

// Human-readable byte size ("12.34 MB"), or "Unknown".
function formatBytes(bytes) {
  if (!bytes || isNaN(bytes)) return "Unknown";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let num = Number(bytes);
  while (num >= 1024 && i < units.length - 1) {
    num /= 1024;
    i++;
  }
  return `${num.toFixed(2)} ${units[i]}`;
}

// Attributes are decoded by the DOM, but regex-scraped hrefs may be escaped.
function unescapeHtml(str) {
  if (!str) return "";
  return str
    .replace(/&amp;/g, "&")
    .replace(/&#38;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function fail(message) {
  return { status: false, message: message || "Scraping failed." };
}

// Base64 -> UTF-8 string, browser-safe (atob returns latin1 bytes).
function decodeBase64Utf8(b64) {
  if (!b64) return "";
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8").decode(bytes);
  } catch (_) {
    return "";
  }
}

// Minimal multipart/form-data encoder (no browser FormData/Blob needed).
function createMultipartBody(fields) {
  const boundary =
    "----WebKitFormBoundary" + Math.random().toString(36).substring(2);
  let body = "";
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      body += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    }
  }
  body += `--${boundary}--\r\n`;
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

// Safe fetch wrapper: returns { status, headers, data, url } or null on error.
async function safeFetch(options, serverName) {
  try {
    return await scraperFetch({ ...options, rawResponse: true }, serverName);
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// MediaFire — file mirror
// ---------------------------------------------------------------------------

export async function scrapeMediafire(url) {
  try {
    if (!url || typeof url !== "string") throw new Error("Invalid URL.");
    const cleanUrl = extractCleanUrl(url);

    const res = await scraperFetch(
      {
        url: cleanUrl,
        method: "GET",
        headers: {
          "User-Agent": CHROME_DESKTOP_UA,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        responseType: "text",
        parseJson: false,
      },
      "MediaFire"
    );

    const html = typeof res === "string" ? res : res?.data || "";
    if (!html || html.includes("error.php?errno=")) {
      throw new Error("MediaFire file not found or has been removed.");
    }

    const doc = parseHTML(html);
    let directUrl = "";

    if (doc) {
      const btn = doc.querySelector("#downloadButton");
      directUrl = btn?.getAttribute("href") || "";
      if (!directUrl || !directUrl.startsWith("http")) directUrl = "";
    }
    if (!directUrl) {
      const match = html.match(
        /href=["'](https?:\/\/download\d*\.mediafire\.com\/[^"']+)["']/i
      );
      if (match) directUrl = unescapeHtml(match[1]);
    }
    if (!directUrl) {
      const aria = html.match(
        /href=["'](https?:\/\/[^"']+)["'][^>]*aria-label=["']Download file/i
      );
      if (aria) directUrl = unescapeHtml(aria[1]);
    }
    if (!directUrl) {
      throw new Error("Could not find direct download link on MediaFire page.");
    }

    let filename = "";
    if (doc) {
      filename = doc.querySelector(".filename")?.textContent?.trim() || "";
    }
    if (!filename) {
      const ariaLabel = html.match(
        /aria-label=["']Download file\s*([^"']+)["']/i
      );
      if (ariaLabel) filename = ariaLabel[1].trim();
    }
    if (!filename) {
      const og = html.match(
        /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
      );
      filename = og ? unescapeHtml(og[1]) : "MediaFire File";
    }

    let size = "";
    if (doc) {
      const li = Array.from(doc.querySelectorAll("ul.details li")).find((el) =>
        /File size:/i.test(el.textContent || "")
      );
      size = li?.querySelector("span")?.textContent?.trim() || "";
    }
    if (!size) {
      const sizeMatch = html.match(/\(([\d.]+\s*(?:MB|GB|KB|B))\)/i);
      if (sizeMatch) size = sizeMatch[1];
    }

    return {
      status: true,
      result: {
        title: filename,
        filename,
        size: size || "Unknown",
        thumbnail: "",
        sourceUrl: url,
        downloads: [
          { type: "file", quality: "Direct Download", url: directUrl },
        ],
      },
    };
  } catch (error) {
    return fail(error.message);
  }
}

// ---------------------------------------------------------------------------
// Pixeldrain — file/list/filesystem mirror
// ---------------------------------------------------------------------------

export async function scrapePixeldrain(url) {
  try {
    if (!url || typeof url !== "string") {
      throw new Error("Invalid Pixeldrain URL or ID.");
    }

    const idMatch =
      url.match(
        /pixeldrain\.com\/(?:u|d|l|api\/file|api\/filesystem)\/([a-zA-Z0-9_-]+)/i
      ) || url.match(/^([a-zA-Z0-9_-]{6,16})$/);
    if (!idMatch) throw new Error("Invalid Pixeldrain URL or ID.");

    const id = idMatch[1];
    const isFs = url.includes("/d/") || url.includes("/filesystem/");
    const isList = url.includes("/l/") || url.includes("/list/");

    if (isList) {
      const data = await scraperFetch(
        {
          url: `https://pixeldrain.com/api/list/${id}`,
          method: "GET",
          parseJson: true,
        },
        "Pixeldrain"
      );
      if (!data || !data.success) throw new Error("Pixeldrain list not found.");
      return {
        status: true,
        result: {
          title: data.title || "Pixeldrain Album",
          thumbnail: "",
          sourceUrl: url,
          downloads: (data.files || []).map((f) => ({
            type: "file",
            quality: `File (${formatBytes(f.size)})`,
            url: `https://pixeldrain.com/api/file/${f.id}?download`,
          })),
        },
      };
    }

    if (isFs) {
      const data = await scraperFetch(
        {
          url: `https://pixeldrain.com/api/filesystem/${id}?stat`,
          method: "GET",
          parseJson: true,
        },
        "Pixeldrain"
      );
      const file = data?.path?.[data?.base_index ?? 0];
      if (!file) throw new Error("Pixeldrain file not found.");
      const directUrl = `https://pixeldrain.com/api/filesystem${
        file.path || "/" + id
      }?attach`;
      return {
        status: true,
        result: {
          title: file.name || "Pixeldrain File",
          thumbnail: "",
          sourceUrl: url,
          downloads: [
            { type: "file", quality: "Direct Download", url: directUrl },
          ],
        },
      };
    }

    // Default: /api/file/{id}/info first
    try {
      const data = await scraperFetch(
        {
          url: `https://pixeldrain.com/api/file/${id}/info`,
          method: "GET",
          parseJson: true,
        },
        "Pixeldrain"
      );
      if (data && data.success) {
        const directUrl = `https://pixeldrain.com/api/file/${id}?download`;
        return {
          status: true,
          result: {
            title: data.name || "Pixeldrain File",
            thumbnail: "",
            sourceUrl: url,
            downloads: [
              { type: "file", quality: "Direct Download", url: directUrl },
            ],
          },
        };
      }
    } catch (_) {}

    // Fallback: filesystem stat
    const fsData = await scraperFetch(
      {
        url: `https://pixeldrain.com/api/filesystem/${id}?stat`,
        method: "GET",
        parseJson: true,
      },
      "Pixeldrain"
    );
    const file = fsData?.path?.[fsData?.base_index ?? 0];
    if (!file) throw new Error("Pixeldrain file not found.");
    const directUrl = `https://pixeldrain.com/api/filesystem${
      file.path || "/" + id
    }?attach`;
    return {
      status: true,
      result: {
        title: file.name || "Pixeldrain File",
        thumbnail: "",
        sourceUrl: url,
        downloads: [
          { type: "file", quality: "Direct Download", url: directUrl },
        ],
      },
    };
  } catch (error) {
    return fail(error.message || "Failed to resolve Pixeldrain link.");
  }
}

// ---------------------------------------------------------------------------
// Google Drive — file mirror
// ---------------------------------------------------------------------------

export async function scrapeGDrive(url) {
  try {
    if (!url || typeof url !== "string") {
      throw new Error("Invalid Google Drive URL or file ID.");
    }

    const idMatch =
      url.match(
        /(?:drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)|docs\.google\.com\/[a-z]+\/d\/)([a-zA-Z0-9_-]+)/i
      ) || url.match(/^([a-zA-Z0-9_-]{25,50})$/);
    if (!idMatch) {
      throw new Error("Could not extract Google Drive file ID from URL.");
    }
    const id = idMatch[1];

    const directUrl = `https://drive.usercontent.google.com/download?id=${id}&export=download&authuser=0`;
    const ucUrl = `https://docs.google.com/uc?export=download&id=${id}`;
    let title = "Google Drive File";

    const res = await safeFetch(
      {
        url: `https://drive.google.com/file/d/${id}/view`,
        method: "GET",
        headers: { "User-Agent": CHROME_DESKTOP_UA },
        responseType: "text",
        parseJson: false,
      },
      "Google Drive"
    );
    const html = typeof res === "string" ? res : res?.data || "";
    if (html) {
      const doc = parseHTML(html);
      if (doc) {
        title =
          doc
            .querySelector('meta[property="og:title"]')
            ?.getAttribute("content") ||
          doc
            .querySelector("title")
            ?.textContent?.replace(/ - Google Drive.*$/, "")
            .trim() ||
          "Google Drive File";
      } else {
        const og = html.match(
          /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
        );
        const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
        title =
          (og && unescapeHtml(og[1])) ||
          (titleTag &&
            unescapeHtml(titleTag[1]).replace(/ - Google Drive.*$/, "").trim()) ||
          "Google Drive File";
      }
    }

    return {
      status: true,
      result: {
        title,
        thumbnail: "",
        sourceUrl: url,
        downloads: [
          { type: "file", quality: "Direct Download (CDN)", url: directUrl },
          { type: "file", quality: "Export URL", url: ucUrl },
        ],
      },
    };
  } catch (error) {
    return fail(error.message || "Failed to resolve Google Drive link.");
  }
}

// ---------------------------------------------------------------------------
// Doodstream — video mirror
// ---------------------------------------------------------------------------

function randomString(length = 10) {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export async function scrapeDoodstream(url) {
  try {
    if (!url || typeof url !== "string") {
      throw new Error("Invalid Doodstream URL.");
    }

    const idMatch = url.match(
      /(?:dood(?:stream)?\.[a-z]+|ds2play\.[a-z]+|doods\.[a-z]+|playmogo\.[a-z]+)\/(?:[ed]|download)\/([a-zA-Z0-9]+)/i
    );
    if (!idMatch) {
      throw new Error("Could not extract Doodstream video ID from URL.");
    }
    const videoId = idMatch[1];
    const urlObj = new URL(url.startsWith("http") ? url : `https://${url}`);
    const host = urlObj.host || "dood.to";
    const embedUrl = `https://${host}/e/${videoId}`;

    const embedRes = await safeFetch(
      {
        url: embedUrl,
        method: "GET",
        headers: {
          "User-Agent": CHROME_DESKTOP_UA,
          Referer: `https://${host}/`,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
        },
        responseType: "text",
        parseJson: false,
      },
      "Doodstream"
    );

    if (!embedRes) throw new Error("Failed to reach Doodstream page.");
    if (embedRes.status === 403) {
      throw new Error(
        "Doodstream is currently protected by Cloudflare challenge."
      );
    }

    const html = typeof embedRes.data === "string" ? embedRes.data : "";
    if (
      html.includes("cf-mitigated") ||
      html.includes("challenges.cloudflare.com")
    ) {
      throw new Error(
        "Doodstream is currently protected by Cloudflare challenge."
      );
    }
    if (html.includes("File not found") || html.includes("Video not found")) {
      throw new Error("Doodstream video not found or has been deleted.");
    }

    // Title: og:title, then .title text, then <title>.
    let title = "";
    const doc = parseHTML(html);
    if (doc) {
      title =
        doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ||
        doc.querySelector(".title")?.textContent?.trim() ||
        doc
          .querySelector("title")
          ?.textContent?.replace(/- DoodStream/g, "")
          .trim() ||
        "";
    }
    if (!title) {
      const og = html.match(
        /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
      );
      const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
      title =
        (og && unescapeHtml(og[1])) ||
        (titleTag &&
          unescapeHtml(titleTag[1]).replace(/- DoodStream/g, "").trim()) ||
        "Doodstream Video";
    }

    const passMatch = html.match(/\/pass_md5\/([a-zA-Z0-9_\-/]+)/);
    if (!passMatch) {
      throw new Error("Could not find pass_md5 token in Doodstream page.");
    }
    const tokenMatch = html.match(/\?token=([a-zA-Z0-9]+)/);
    const token = tokenMatch ? tokenMatch[1] : "";

    const passUrl = `https://${host}/pass_md5/${passMatch[1]}`;
    const passRes = await safeFetch(
      {
        url: passUrl,
        method: "GET",
        headers: { "User-Agent": CHROME_DESKTOP_UA, Referer: embedUrl },
        responseType: "text",
        parseJson: false,
      },
      "Doodstream"
    );
    const rawDirectUrl =
      typeof passRes?.data === "string" ? passRes.data.trim() : "";
    if (!rawDirectUrl || !rawDirectUrl.startsWith("http")) {
      throw new Error(
        "Failed to retrieve playable URL from Doodstream pass endpoint."
      );
    }

    const finalUrl = `${rawDirectUrl}${randomString(10)}?token=${token}&expiry=${Date.now()}`;

    return {
      status: true,
      result: {
        title,
        thumbnail: "",
        sourceUrl: url,
        downloads: [
          { type: "MP4", quality: "Direct Stream", url: finalUrl },
        ],
      },
    };
  } catch (error) {
    return fail(error.message || "Failed to resolve Doodstream URL.");
  }
}

// ---------------------------------------------------------------------------
// Catbox — collection album or direct file mirror
// ---------------------------------------------------------------------------

export async function scrapeCatbox(url) {
  try {
    if (!url || typeof url !== "string") {
      throw new Error("Invalid Catbox URL.");
    }
    const clean = url.trim();

    // Album: catbox.moe/c/{id}
    const albumMatch = clean.match(/catbox\.moe\/c\/([a-zA-Z0-9]+)/i);
    if (albumMatch) {
      const res = await scraperFetch(
        {
          url: clean,
          method: "GET",
          responseType: "text",
          parseJson: false,
        },
        "Catbox"
      );
      const html = typeof res === "string" ? res : res?.data || "";
      const doc = parseHTML(html);

      let title = "";
      if (doc) {
        title =
          doc.querySelector(".title h1")?.textContent?.trim() ||
          doc.querySelector("title")?.textContent?.trim() ||
          "";
      }
      if (!title) {
        const t = html.match(/<title[^>]*>([^<]*)<\/title>/i);
        title = t ? unescapeHtml(t[1]).trim() : "";
      }
      title = title || "Catbox Collection";

      const downloads = [];
      const seen = new Set();
      const pushFile = (href) => {
        if (!href || seen.has(href)) return;
        seen.add(href);
        const fn = href.split("/").pop() || "file";
        downloads.push({ type: "file", quality: "Original", url: href });
      };

      if (doc) {
        doc
          .querySelectorAll(
            "a[href*='files.catbox.moe'], a[href*='litter.catbox.moe']"
          )
          .forEach((a) => pushFile(a.getAttribute("href")));
      } else {
        const re = /href=["']([^"']*(?:files|litter)\.catbox\.moe\/[^"']+)["']/gi;
        let m;
        while ((m = re.exec(html)) !== null) pushFile(unescapeHtml(m[1]));
      }

      if (downloads.length === 0) {
        throw new Error("No files found in Catbox collection.");
      }

      return {
        status: true,
        result: {
          title,
          thumbnail: "",
          sourceUrl: url,
          downloads,
        },
      };
    }

    // Direct file: files.catbox.moe or litter.catbox.moe
    const targetUrl = clean.startsWith("http") ? clean : `https://${clean}`;
    const fileMatch = clean.match(
      /(?:files|litter|de)\.catbox\.moe\/([a-zA-Z0-9_.-]+)/i
    );

    let contentLength;
    const headRes = await safeFetch(
      { url: targetUrl, method: "HEAD", rawResponse: true },
      "Catbox"
    );
    if (headRes) {
      const h = headRes.headers || {};
      contentLength = h["content-length"] || h["Content-Length"];
    }
    if (!contentLength) {
      const rangeRes = await safeFetch(
        {
          url: targetUrl,
          method: "GET",
          headers: { Range: "bytes=0-0" },
          responseType: "text",
          parseJson: false,
        },
        "Catbox"
      );
      if (rangeRes?.headers) {
        const h = rangeRes.headers;
        contentLength =
          h["content-length"] ||
          h["Content-Length"] ||
          (h["content-range"] || h["Content-Range"])?.split("/")[1];
      }
    }

    const filename = fileMatch
      ? fileMatch[1]
      : targetUrl.split("/").pop().split("?")[0] || "catbox_file";

    return {
      status: true,
      result: {
        title: filename,
        size: formatBytes(contentLength),
        thumbnail: "",
        sourceUrl: url,
        downloads: [
          { type: "file", quality: "Direct Download", url: targetUrl },
        ],
      },
    };
  } catch (error) {
    return fail(error.message || "Failed to resolve Catbox URL.");
  }
}

// ---------------------------------------------------------------------------
// SoundLoaders (spotimate.app engine) — extra fallback for Spotify
// ---------------------------------------------------------------------------

export async function scrapeSoundcloudMirror(url) {
  try {
    if (!url || typeof url !== "string") {
      throw new Error("Invalid Spotify URL.");
    }
    const cleanUrl = url.trim().split("?")[0];
    const BASE = "https://spotimate.app";
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

    // 1. Seed cookies from the landing page.
    let cookies = "";
    const r1 = await safeFetch(
      {
        url: BASE + "/en1",
        method: "GET",
        headers: { "User-Agent": ua, Accept: "*/*" },
        responseType: "text",
        parseJson: false,
      },
      "SoundLoaders"
    );
    if (r1?.headers) cookies = getCookiesFromHeaders(r1.headers);

    // 2. Optional user-verify handshake to obtain a token (rawResponse for cookies).
    let token = "";
    const vRes = await safeFetch(
      {
        url: BASE + "/api/userverify",
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "User-Agent": ua,
          "X-Requested-With": "XMLHttpRequest",
          Referer: BASE + "/en1",
          Origin: BASE,
          ...(cookies ? { Cookie: cookies } : {}),
        },
        data: serializeData({ url: cleanUrl }),
      },
      "SoundLoaders"
    );
    if (vRes) {
      let vData = vRes.data;
      if (typeof vData === "string") {
        try {
          vData = JSON.parse(vData);
        } catch (_) {
          vData = null;
        }
      }
      if (vData?.token) token = vData.token;
      const vCookies = getCookiesFromHeaders(vRes.headers || {});
      if (vCookies) cookies = cookies ? `${cookies}; ${vCookies}` : vCookies;
    }

    // 3. Main /action multipart resolve.
    const actMp = createMultipartBody({ url: cleanUrl, cftoken: token });
    const actRes = await scraperFetch(
      {
        url: BASE + "/action",
        method: "POST",
        headers: {
          "Content-Type": actMp.contentType,
          "User-Agent": ua,
          Referer: BASE + "/en1",
          Origin: BASE,
          ...(cookies ? { Cookie: cookies } : {}),
        },
        data: actMp.body,
        parseJson: true,
      },
      "SoundLoaders"
    );

    if (!actRes || actRes.success === false) {
      throw new Error(actRes?.message || "Spotimate returned failure.");
    }

    const html = actRes.html || "";
    const doc = parseHTML(html);

    // Title / artist / thumbnail.
    let titleH = "";
    let artistP = "";
    let thumbImg = "";
    if (doc) {
      titleH = doc.querySelector("h2, h3")?.textContent?.trim() || "";
      artistP =
        doc
          .querySelector('p.text-sm, p[class*="text-white"], .spotifymate-middle p')
          ?.textContent?.trim() || "";
      thumbImg =
        doc
          .querySelector('img[class*="rounded"], .spotifymate img, img')
          ?.getAttribute("src") || "";
    }

    // Collect <form> elements with their data/token/base inputs.
    const tracks = [];
    const forms = [];
    if (doc) {
      forms.push(...doc.querySelectorAll("form"));
    } else {
      const formRe = /<form[\s\S]*?<\/form>/gi;
      let fm;
      while ((fm = formRe.exec(html)) !== null) {
        const block = fm[0];
        const dataVal =
          block.match(/name=["']data["'][^>]*value=["']([^"']*)["']/i)?.[1] ||
          block.match(/value=["']([^"']*)["'][^>]*name=["']data["']/i)?.[1] ||
          "";
        const trackToken =
          block.match(/name=["']token["'][^>]*value=["']([^"']*)["']/i)?.[1] ||
          block.match(
            /name=["']track_token["'][^>]*value=["']([^"']*)["']/i
          )?.[1] ||
          "";
        const baseVal =
          block.match(/name=["']base["'][^>]*value=["']([^"']*)["']/i)?.[1] ||
          cleanUrl;
        if (!dataVal && !trackToken) continue;
        tracks.push({ data: dataVal, base: baseVal, trackToken });
      }
    }

    if (doc) {
      forms.forEach((form) => {
        const getVal = (up, name) =>
          form
            .querySelector(`input[name="${name}"]`)
            ?.getAttribute("value") || "";
        const dataVal = getVal(form, "data");
        const trackToken =
          getVal(form, "token") || getVal(form, "track_token");
        const baseVal = getVal(form, "base") || cleanUrl;
        if (!dataVal && !trackToken) return;
        tracks.push({ data: dataVal, base: baseVal, trackToken });
      });
    }

    if (tracks.length === 0) {
      throw new Error("No tracks found from SoundLoaders.");
    }

    // Decorate each track (base64 data payload carries title/artist/cover).
    tracks.forEach((t) => {
      if (t.data) {
        try {
          const decoded = JSON.parse(decodeBase64Utf8(t.data) || "{}");
          t.title = decoded.name || decoded.title || "";
          t.artist = decoded.artist || decoded.singer || "";
          t.thumbnail = decoded.cover || "";
        } catch (_) {}
      }
      t.title = t.title || titleH || "Spotify Track";
      t.artist = t.artist || artistP || "";
      t.thumbnail = t.thumbnail || thumbImg;
    });

    const downloads = [];
    const firstTrack = tracks[0];

    // 4. Resolve the first track's actual MP3 via /action/track.
    if (firstTrack.data && firstTrack.trackToken) {
      try {
        const trackMp = createMultipartBody({
          data: firstTrack.data,
          base: firstTrack.base || cleanUrl,
          token: firstTrack.trackToken,
        });
        const dlRes = await scraperFetch(
          {
            url: BASE + "/action/track",
            method: "POST",
            headers: {
              "Content-Type": trackMp.contentType,
              "User-Agent": ua,
              Referer: BASE + "/en1",
              Origin: BASE,
              ...(cookies ? { Cookie: cookies } : {}),
            },
            data: trackMp.body,
            parseJson: true,
          },
          "SoundLoaders"
        );

        const dlHtml = dlRes?.data || dlRes?.html || "";
        if (dlHtml) {
          const links = [];
          const $dl = parseHTML(dlHtml);
          if ($dl) {
            $dl.querySelectorAll("a[href^='http']").forEach((a) => {
              links.push({
                href: a.getAttribute("href"),
                text: a.textContent?.trim() || "",
              });
            });
          } else {
            const re = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
            let m;
            while ((m = re.exec(dlHtml)) !== null) {
              links.push({
                href: unescapeHtml(m[1]),
                text: m[2].replace(/<[^>]+>/g, "").trim(),
              });
            }
          }

          links.forEach(({ href, text }) => {
            const lower = (text || "").toLowerCase();
            if (
              href &&
              !href.includes("tunecable") &&
              !href.includes("premium") &&
              !lower.includes("another song")
            ) {
              const isCover =
                lower.includes("cover") ||
                href.includes("cover") ||
                href.includes("scdn.co") ||
                /\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(href);
              downloads.push({
                type: isCover ? "PHOTO" : "MP3",
                quality: isCover ? "cover" : "320kbps",
                url: href,
              });
            }
          });
        }
      } catch (_) {}
    }

    // Fallback: expose unresolved track endpoints rather than nothing.
    if (downloads.length === 0) {
      tracks.forEach((t) => {
        const label = t.artist ? `${t.artist} - ${t.title}` : t.title;
        downloads.push({
          type: "MP3",
          quality: "320kbps",
          title: label,
          url: BASE + "/action",
        });
      });
    }

    return {
      status: true,
      result: {
        title: firstTrack.title || titleH || "Spotify Track",
        artist: firstTrack.artist || artistP || undefined,
        thumbnail: firstTrack.thumbnail || thumbImg,
        sourceUrl: url,
        downloads,
      },
    };
  } catch (err) {
    return fail(err.message || "Failed to scrape Spotify via SoundLoaders.");
  }
}

// ---------------------------------------------------------------------------
// ssstik-style TikTok no-watermark mirror
// ---------------------------------------------------------------------------

const SSSTIK_BASE = "https://ssstik.io";
const TT_URL_RE =
  /https:\/\/(?:(?:m|www|vm|vt|lite)?\.?tiktok\.com\/((?:.*\b(?:(?:usr|v|embed|user|video|photo)\/|\?shareId=|\&item_id=)(\d+))|\w+)|(?:www\.)?tt\.site\/(?:t\/)?[a-zA-Z0-9_-]+)/;
const SSSTIK_TOKEN_RE = /s_tt\s*=\s*'([^']+)'/;

export async function scrapeSsstik(url) {
  try {
    if (!url || typeof url !== "string") {
      throw new Error("Must be a valid tiktok url.");
    }

    const cleanUrl = url
      .trim()
      .replace(
        /^(?:https?:\/\/)?(?:www\.)?tt\.site\/(?:t\/)?/i,
        "https://vt.tiktok.com/"
      );

    if (!TT_URL_RE.test(cleanUrl)) {
      throw new Error("Must be a valid tiktok url.");
    }

    const ua = [CHROME_DESKTOP_UA, CHROME_UA, SAFARI_MOBILE_UA][
      Math.floor(Math.random() * 3)
    ];

    // 1. Fetch session token from the ssstik landing page.
    const tokenRes = await scraperFetch(
      {
        url: SSSTIK_BASE + "/",
        method: "GET",
        headers: {
          "User-Agent": ua,
          Referer: "https://ssstik.io/id",
          Origin: SSSTIK_BASE,
        },
        responseType: "text",
        parseJson: false,
      },
      "ssstik"
    );
    const landingHtml = typeof tokenRes === "string" ? tokenRes : tokenRes?.data || "";
    const tokenMatch = landingHtml.match(SSSTIK_TOKEN_RE);
    if (!tokenMatch) throw new Error("Can't find session token on ssstik.");
    const token = tokenMatch[1];

    // 2. Submit the link, receive the result fragment (htmx POST).
    const resultRes = await scraperFetch(
      {
        url: SSSTIK_BASE + "/abc?url=dl",
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "HX-Request": "true",
          "HX-Trigger": "submit",
          "HX-Target": "target",
          "User-Agent": ua,
          Referer: "https://ssstik.io/id",
          Origin: SSSTIK_BASE,
        },
        data: serializeData({ id: cleanUrl, locale: "id", tt: token }),
        responseType: "text",
        parseJson: false,
      },
      "ssstik"
    );
    const html = typeof resultRes === "string" ? resultRes : resultRes?.data || "";

    if (
      html.includes("Please paste a valid link") ||
      (html.includes("Error") && !html.includes("download"))
    ) {
      throw new Error("Invalid link or failed to fetch data.");
    }

    const doc = parseHTML(html);

    let title = "";
    let author = "";
    let avatarUrl = "";
    if (doc) {
      title = doc.querySelector("p.maintext")?.textContent?.trim() || "";
      author = doc.querySelector("h2")?.textContent?.trim() || "";
      avatarUrl = doc.querySelector("img.result_author")?.getAttribute("src") || "";
    } else {
      title =
        unescapeHtml(
          html.match(/<p[^>]+class=["'][^"']*maintext[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] || ""
        ).replace(/<[^>]+>/g, "").trim();
      author =
        unescapeHtml(html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || "")
          .replace(/<[^>]+>/g, "")
          .trim();
      avatarUrl =
        html.match(/<img[^>]+class=["'][^"']*result_author[^"']*["'][^>]+src=["']([^"']+)["']/i)?.[1] ||
        "";
    }

    let isPhoto = false;
    const downloads = [];
    const pushUnique = (type, href) => {
      if (!href) return;
      if (!downloads.some((d) => d.url === href)) downloads.push({ type, url: href });
    };

    const isPhotoPage = !!doc
      ? doc.querySelector("ul.splide__list") ||
        doc.querySelector("a.slide") ||
        doc.querySelector("a.download_slide")
      : /splide__list|class=["'][^"']*slide|download_slide/.test(html);

    if (isPhotoPage) {
      isPhoto = true;
      if (doc) {
        doc
          .querySelectorAll("a.slide, a.download_slide")
          .forEach((a) => pushUnique("PHOTO", a.getAttribute("href")));
        pushUnique("MP3", doc.querySelector("a.music")?.getAttribute("href"));
      } else {
        const re =
          /<a[^>]+class=["'][^"']*(?:slide|download_slide)[^"']*["'][^>]+href=["']([^"']+)["']/gi;
        let m;
        while ((m = re.exec(html)) !== null) pushUnique("PHOTO", unescapeHtml(m[1]));
        const music = html.match(
          /<a[^>]+class=["'][^"']*music[^"']*["'][^>]+href=["']([^"']+)["']/i
        );
        if (music) pushUnique("MP3", unescapeHtml(music[1]));
      }
    } else {
      if (doc) {
        doc.querySelectorAll("a").forEach((a) => {
          const href = a.getAttribute("href");
          const text = (a.textContent || "").trim().toLowerCase();
          const cls = a.className || "";
          if (!href || href === "/" || href.includes("snaptik")) return;
          if (
            /without_watermark/.test(cls) ||
            text.includes("tanpa tanda air") ||
            text.includes("without watermark")
          ) {
            pushUnique("MP4", href);
          } else if (/music/.test(cls) || text.includes("mp3") || text.includes("music")) {
            pushUnique("MP3", href);
          }
        });
      } else {
        const re = /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(html)) !== null) {
          const href = unescapeHtml(m[1]);
          const inner = m[2];
          const cls = (m[0].match(/class=["']([^"']*)["']/i) || [])[1] || "";
          const text = inner.replace(/<[^>]+>/g, "").trim().toLowerCase();
          if (!href || href === "/" || href.includes("snaptik")) continue;
          if (
            /without_watermark/.test(cls) ||
            text.includes("tanpa tanda air") ||
            text.includes("without watermark")
          ) {
            pushUnique("MP4", href);
          } else if (/music/.test(cls) || text.includes("mp3") || text.includes("music")) {
            pushUnique("MP3", href);
          }
        }
      }

      if (downloads.length === 0) {
        const re = /<a[^>]+class=["'][^"']*pure-button[^"']*["'][^>]+href=["']([^"']*dl=[^"']+)["']/gi;
        let m;
        while ((m = re.exec(html)) !== null) pushUnique("MP4", unescapeHtml(m[1]));
      }
    }

    if (downloads.length === 0) {
      throw new Error("No download links found from ssstik.");
    }

    return {
      status: true,
      result: {
        title: title || "TikTok Content",
        author: author || "Unknown",
        thumbnail: avatarUrl || "",
        sourceUrl: url,
        downloads,
      },
    };
  } catch (error) {
    return fail(error.message);
  }
}
