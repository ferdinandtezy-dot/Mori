// Comot LinkHosts — platform routing for file hosts, comic & anime sources.
// GNU General Public License v3.0 — (C) 2026 coflyn.
//
// Adds the platforms Comot's core engine does not ship yet, using the same
// pure-browser resolver approach as ./mirrors.js (scraperFetch + regex /
// DOMParser, zero node deps, zero bundler).

import { scraperFetch } from "./httpHelper.js";
import { CHROME_DESKTOP_UA, CHROME_MOBILE_UA } from "../utils/http.js";
import {
  scrapeMediafire,
  scrapePixeldrain,
  scrapeGDrive,
  scrapeDoodstream,
  scrapeCatbox,
} from "./mirrors.js";

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/**
 * Returns the link-host / comic / anime platform key for a URL, or null.
 * @param {string} url
 * @returns {string|null}
 */
export function detectLinkHost(url) {
  if (!url || typeof url !== "string") return null;
  const u = url.toLowerCase();

  // File hosts
  if (u.includes("mediafire.com")) return "mediafire";
  if (u.includes("pixeldrain.com")) return "pixeldrain";
  if (u.includes("drive.google.com") || u.includes("docs.google.com/file"))
    return "gdrive";
  if (
    /(?:doodstream\.com|ds2play\.com|doods\.pro|dood\.(?:to|so|ws|pm|wf|cx|sh|watch)|playmogo\.)/i.test(
      u,
    )
  )
    return "doodstream";
  if (
    u.includes("catbox.moe") ||
    u.includes("litterbox.catbox.moe") ||
    u.includes("litter.catbox.moe")
  )
    return "catbox";
  if (u.includes("soundcloud.com")) return "soundcloud";

  // Comics
  if (u.includes("mangadex.org")) return "mangadex";
  if (u.includes("komiku.org") || u.includes("komiku.id")) return "komiku";
  if (u.includes("komikindo.")) return "komikindo";
  if (u.includes("kiryuu.to") || u.includes("kiryuu.id")) return "kiryuu";

  // Anime
  if (u.includes("otakudesu.")) return "otakudesu";
  if (u.includes("animetosho.org")) return "animetosho";

  return null;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function parseHTML(html) {
  try {
    if (typeof DOMParser === "undefined") return null;
    return new DOMParser().parseFromString(html || "", "text/html");
  } catch (_) {
    return null;
  }
}

function unescapeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function fail(message) {
  return { status: false, message: message || "Resolve failed." };
}

async function getText(url, headers = {}, serverName = "Comot") {
  try {
    const res = await scraperFetch(
      {
        url,
        method: "GET",
        headers: { "User-Agent": CHROME_DESKTOP_UA, ...headers },
        responseType: "text",
        parseJson: false,
      },
      serverName,
    );
    return typeof res === "string" ? res : res?.data || "";
  } catch (_) {
    return "";
  }
}

// ---------------------------------------------------------------------------
// MangaDex — chapter pages via public API
// ---------------------------------------------------------------------------

const MANGADEX_API = "https://api.mangadex.org";

/**
 * Scrapes a MangaDex chapter URL into its page images.
 * NOTE: api.mangadex.org serves an HTML browser-challenge page when a
 * Chrome-style User-Agent is sent. A neutral UA gets the JSON API.
 * @param {string} url
 * @returns {Promise<object>}
 */
export async function scrapeMangaDex(url) {
  try {
    const m = String(url || "").match(
      /mangadex\.org\/chapter\/([0-9a-f-]{36})/i,
    );
    if (!m) throw new Error("Could not extract MangaDex chapter ID.");
    const chapterId = m[1];

    // Neutral UA on purpose — see note above.
    const metaRaw = await getText(
      `${MANGADEX_API}/chapter/${chapterId}`,
      { "User-Agent": "Comot/1.0 (+scraper)" },
      "MangaDex",
    );
    let meta = null;
    try {
      meta = JSON.parse(metaRaw);
    } catch (_) {}
    const attrs = meta?.data?.attributes;
    if (!attrs) throw new Error("MangaDex chapter metadata not found.");

    const chapterNo = attrs.chapter || "?";
    const chapterTitle = attrs.title || "";

    // Pages come from the at-home server, not the chapter entity.
    const atHomeRaw = await getText(
      `${MANGADEX_API}/at-home/server/${chapterId}`,
      { "User-Agent": "Comot/1.0 (+scraper)" },
      "MangaDex",
    );
    let atHome = null;
    try {
      atHome = JSON.parse(atHomeRaw);
    } catch (_) {}
    const baseUrl = atHome?.baseUrl;
    const hash = atHome?.chapter?.hash;
    const pages = Array.isArray(atHome?.chapter?.data)
      ? atHome.chapter.data
      : Array.isArray(atHome?.chapter?.dataSaver)
        ? atHome.chapter.dataSaver
        : [];
    const useSaver = !(Array.isArray(atHome?.chapter?.data) && atHome.chapter.data.length);
    if (!baseUrl || !hash || !pages.length)
      throw new Error("MangaDex at-home server not available for this chapter.");

    const downloads = pages.map((file, i) => ({
      type: "image",
      quality: `Page ${i + 1}`,
      url: `${baseUrl}/${useSaver ? "data-saver" : "data"}/${hash}/${file}`,
      filename: `page-${String(i + 1).padStart(3, "0")}.${file.split(".").pop() || "jpg"}`,
    }));

    return {
      status: true,
      result: {
        title: `Chapter ${chapterNo}${chapterTitle ? " — " + chapterTitle : ""}`,
        author: "MangaDex",
        thumbnail: "",
        type: "comic",
        sourceUrl: url,
        downloads,
      },
    };
  } catch (error) {
    return fail(error.message);
  }
}

// ---------------------------------------------------------------------------
// Generic comic chapter scraper (image-tag extraction)
// ---------------------------------------------------------------------------

/**
 * Scrapes a comic chapter page by extracting chapter <img> sources.
 * @param {string} url
 * @param {object} [opts]
 * @param {string} [opts.selector] - CSS selector for the page container
 * @param {RegExp} [opts.keep] - filter for image URLs
 * @param {string} [opts.name]
 * @returns {Promise<object>}
 */
export async function scrapeComicChapter(url, opts = {}) {
  const name = opts.name || "Comic";
  try {
    const html = await getText(
      url,
      { Referer: new URL(url).origin + "/" },
      name,
    );
    if (!html) throw new Error(`${name} page could not be loaded.`);

    const doc = parseHTML(html);
    const urls = [];

    if (doc) {
      const scope = opts.selector
        ? doc.querySelector(opts.selector) || doc
        : doc;
      scope.querySelectorAll("img").forEach((img) => {
        const src =
          img.getAttribute("src") ||
          img.getAttribute("data-src") ||
          img.getAttribute("data-lazy-src") ||
          "";
        if (src && /^https?:\/\//i.test(src)) urls.push(src);
      });
    }

    if (!urls.length) {
      const re = /<img[^>]+(?:data-)?src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp|gif)[^"']*)["']/gi;
      let m;
      while ((m = re.exec(html)) !== null) urls.push(unescapeHtml(m[1]));
    }

    const keep = opts.keep || /\.(jpg|jpeg|png|webp)/i;
    const filtered = urls.filter(
      (u) =>
        keep.test(u) &&
        !/logo|icon|avatar|banner|ads|placeholder/i.test(u) &&
        !u.startsWith("data:"),
    );
    const unique = Array.from(new Set(filtered));

    if (!unique.length) throw new Error(`No chapter images found on ${name}.`);

    let title = name + " Chapter";
    if (doc) {
      title =
        doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ||
        doc.querySelector("h1")?.textContent?.trim() ||
        doc.querySelector("title")?.textContent?.trim() ||
        title;
    }

    return {
      status: true,
      result: {
        title: unescapeHtml(title),
        author: name,
        thumbnail: "",
        type: "comic",
        sourceUrl: url,
        downloads: unique.map((u, i) => ({
          type: "image",
          quality: `Page ${i + 1}`,
          url: u,
          filename: `page-${String(i + 1).padStart(3, "0")}.jpg`,
        })),
      },
    };
  } catch (error) {
    return fail(error.message);
  }
}

// ---------------------------------------------------------------------------
// Anime — episode mirror links (Otakudesu / AnimeTosho style)
// ---------------------------------------------------------------------------

/**
 * Scrapes an anime episode page: collects mirror/download links found in the
 * episode body.
 * @param {string} url
 * @param {object} [opts]
 * @param {string} [opts.name]
 * @returns {Promise<object>}
 */
export async function scrapeAnimeEpisode(url, opts = {}) {
  const name = opts.name || "Anime";
  try {
    const html = await getText(
      url,
      { Referer: new URL(url).origin + "/" },
      name,
    );
    if (!html) throw new Error(`${name} page could not be loaded.`);

    const doc = parseHTML(html);
    const downloads = [];

    if (doc) {
      doc.querySelectorAll("a").forEach((a) => {
        const href = a.getAttribute("href") || "";
        const text = a.textContent?.trim() || "";
        if (
          /^https?:\/\//i.test(href) &&
          /(?:download|dl|mirror|720p|480p|360p|1080p|mp4|mkv)/i.test(text + " " + href) &&
          !/facebook|twitter|instagram|whatsapp|telegram/i.test(href)
        ) {
          downloads.push({
            type: "video",
            quality: text.slice(0, 60) || "Download",
            url: href,
          });
        }
      });
    }

    if (!downloads.length) {
      const re = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([^<]{2,60})<\/a>/gi;
      let m;
      while ((m = re.exec(html)) !== null) {
        if (/(?:720p|480p|360p|1080p|mp4|mkv|download)/i.test(m[2])) {
          downloads.push({
            type: "video",
            quality: unescapeHtml(m[2]).slice(0, 60),
            url: m[1],
          });
        }
      }
    }

    const unique = Array.from(
      new Map(downloads.map((d) => [d.url, d])).values(),
    );
    if (!unique.length)
      throw new Error(`No episode mirrors found on ${name}.`);

    let title = name + " Episode";
    if (doc) {
      title =
        doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ||
        doc.querySelector("h1")?.textContent?.trim() ||
        doc.querySelector("title")?.textContent?.trim() ||
        title;
    }

    return {
      status: true,
      result: {
        title: unescapeHtml(title),
        author: name,
        thumbnail: "",
        type: "video",
        sourceUrl: url,
        downloads: unique,
      },
    };
  } catch (error) {
    return fail(error.message);
  }
}

// ---------------------------------------------------------------------------
// Public entry — routes a URL to the right link-host / comic / anime scraper
// ---------------------------------------------------------------------------

/**
 * Scrapes file hosts, comics and anime URLs Comot's core engine does not cover.
 * @param {string} url
 * @param {string} platform - key from detectLinkHost()
 * @returns {Promise<object>} project standard result shape
 */
export async function scrapeLinkHosts(url, platform) {
  switch (platform) {
    case "mediafire":
      return scrapeMediafire(url);
    case "pixeldrain":
      return scrapePixeldrain(url);
    case "gdrive":
      return scrapeGDrive(url);
    case "doodstream":
      return scrapeDoodstream(url);
    case "catbox":
      return scrapeCatbox(url);

    case "mangadex":
      return scrapeMangaDex(url);
    case "komiku":
      return scrapeComicChapter(url, {
        name: "Komiku",
        selector: "#Baca_Komik, .chapter-body, #readerarea",
      });
    case "komikindo":
      return scrapeComicChapter(url, {
        name: "Komikindo",
        selector: "#ch-images, .chapter-image, #readerarea",
      });
    case "kiryuu":
      return scrapeComicChapter(url, {
        name: "Kiryuu",
        selector: "#ch-images, .chapter-content, #readerarea",
      });

    case "otakudesu":
      return scrapeAnimeEpisode(url, { name: "OtakuDesu" });
    case "animetosho":
      return scrapeAnimeEpisode(url, { name: "AnimeTosho" });

    default:
      return fail(`Unsupported link-host platform: ${platform}`);
  }
}

export { CHROME_MOBILE_UA };
