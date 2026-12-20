#!/usr/bin/env node
/**
 * build.js
 * ─────────────────────────────────────────────────────────────────────
 * 1. Makes every product/category image a local file:
 *    - images pasted into the CMS as base64 ("data:image/...") are written
 *      to assets/products/ and the content file is updated to point at them;
 *    - images linked from other websites are downloaded the same way, so the
 *      site never depends on (or leaks visitors to) third-party image hosts.
 *    Pass --offline to skip the downloads (they are retried on the next build).
 * 2. Reads content/products/*.json and writes products.json (full data) and
 *    products.min.json (only the fields the storefront uses).
 * 3. Points cards at -thumb.webp and the product gallery at -full.webp copies.
 * 4. Reads content/categories/ and builds categories.json.
 * 5. Pre-renders categories, filter tabs and product cards into index.html,
 *    with every piece of CMS text HTML-escaped.
 * 6. Stamps version hashes into index.html, sw.js and catalog-version.json so
 *    browsers pick up new CSS/JS and new catalog data without manual ?v= bumps.
 */

const fs     = require("fs");
const path   = require("path");
const crypto = require("crypto");

const ROOT            = __dirname;
const CONTENT_DIR     = path.join(ROOT, "content", "products");
const CATEGORIES_DIR  = path.join(ROOT, "content", "categories");
const IMG_DIR_REL     = "assets/products";
const IMG_DIR         = path.join(ROOT, IMG_DIR_REL);
const OUTPUT_FILE     = path.join(ROOT, "products.json");
const OUTPUT_MIN_FILE = path.join(ROOT, "products.min.json");
const CATEGORIES_OUTPUT_FILE = path.join(ROOT, "categories.json");
const VERSION_FILE    = path.join(ROOT, "catalog-version.json");
const INDEX_HTML_FILE = path.join(ROOT, "index.html");
const SW_FILE         = path.join(ROOT, "sw.js");

const OFFLINE = process.argv.includes("--offline");
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

// Fields the storefront (app.js) actually reads. Everything else stays in
// products.json but is not shipped to every visitor.
const PUBLIC_FIELDS = [
  "id", "category",
  "name_en", "name_am",
  "description_en", "description_am",
  "features_en", "features_am",
  "tag_en", "tag_am",
  "price_type", "price_display_en", "price_display_am", "price_tiers",
  "negotiable", "tiktok_review",
  "image_thumb", "image_full", "gallery",
];

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────
const sha = (data, len = 10) => crypto.createHash("sha256").update(data).digest("hex").slice(0, len);

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
}

// JSON that is safe to place inside a <script> element.
function scriptSafeJson(data) {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// Detect the real image type from the file's first bytes.
function sniffImageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf[0] === 0x89 && buf.toString("ascii", 1, 4) === "PNG") return "png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.toString("ascii", 0, 3) === "GIF") return "gif";
  return null;
}

function slugify(s) {
  return String(s || "image").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "image";
}

function saveImageBuffer(buf, baseName) {
  const ext = sniffImageExt(buf);
  if (!ext) throw new Error("not a recognised image (jpg/png/webp/gif)");
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(`image too large (${buf.length} bytes)`);
  const name = `${slugify(baseName)}-${sha(buf, 8)}.${ext}`;
  fs.mkdirSync(IMG_DIR, { recursive: true });
  const target = path.join(IMG_DIR, name);
  if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
  return `${IMG_DIR_REL}/${name}`;
}

async function downloadImage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; catalog-image-fetcher)" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_IMAGE_BYTES) throw new Error(`image too large (${len} bytes)`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turn an image reference into a local path when possible.
 * Returns the (possibly unchanged) reference.
 */
async function localizeImageRef(ref, baseName, where) {
  if (typeof ref !== "string" || ref === "") return ref;

  const dataMatch = ref.match(/^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i);
  if (dataMatch) {
    try {
      const local = saveImageBuffer(Buffer.from(dataMatch[1], "base64"), `${baseName}-embedded`);
      console.log(`  ${where}: saved pasted image as ${local}`);
      return local;
    } catch (err) {
      console.warn(`  WARN ${where}: could not convert pasted image: ${err.message}`);
      return ref;
    }
  }

  if (/^https?:\/\//i.test(ref)) {
    if (OFFLINE) return ref;
    try {
      const local = saveImageBuffer(await downloadImage(ref), `${baseName}-remote`);
      console.log(`  ${where}: downloaded ${ref.slice(0, 70)} -> ${local}`);
      return local;
    } catch (err) {
      console.warn(`  WARN ${where}: could not download ${ref.slice(0, 70)}: ${err.message} (kept as external link)`);
      return ref;
    }
  }

  return ref.replace(/^\/+/, "");
}

// Rewrites a content file only when one of its image references changed.
async function localizeContentFile(filePath, item, imageFieldNames, baseName) {
  let changed = false;
  const where = path.relative(ROOT, filePath);

  for (const field of imageFieldNames) {
    if (typeof item[field] === "string" && item[field]) {
      const next = await localizeImageRef(item[field], baseName, where);
      if (next !== item[field]) { item[field] = next; changed = true; }
    }
  }

  if (Array.isArray(item.images)) {
    for (let i = 0; i < item.images.length; i++) {
      const entry = item.images[i];
      const ref = entry && typeof entry === "object" ? entry.image : entry;
      const next = await localizeImageRef(ref, baseName, where);
      if (next !== ref) {
        if (entry && typeof entry === "object") entry.image = next; else item.images[i] = next;
        changed = true;
      }
    }
  }

  if (changed) fs.writeFileSync(filePath, JSON.stringify(item, null, 2), "utf8");
  return item;
}

function resolveVariant(rawPath, variant) {
  if (!rawPath) return "";
  if (rawPath.includes(`-${variant}.webp`)) return rawPath;
  const match = rawPath.match(/assets\/products\/(.+)\.(jpe?g|png|webp|gif)$/i);
  if (match) {
    const stem = match[1].replace(/-(thumb|full)$/, "");
    const candidate = `${IMG_DIR_REL}/${stem}-${variant}.webp`;
    if (fs.existsSync(path.join(ROOT, candidate))) return candidate;
  }
  return rawPath;
}
const resolveWebpThumb = p => resolveVariant(p, "thumb");
const resolveWebpFull  = p => resolveVariant(p, "full");

function readJsonDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort().map(file => {
    const filePath = path.join(dir, file);
    try {
      return { filePath, file, data: JSON.parse(fs.readFileSync(filePath, "utf8")) };
    } catch (err) {
      console.error(`ERROR parsing ${file}: ${err.message}`);
      process.exit(1);
    }
  });
}

// ─────────────────────────────────────────────────────────────────────
// Build
// ─────────────────────────────────────────────────────────────────────
async function main() {
  if (!fs.existsSync(CONTENT_DIR)) {
    console.error("ERROR: content/products/ directory not found.");
    process.exit(1);
  }

  const productFiles = readJsonDir(CONTENT_DIR);
  if (productFiles.length === 0) {
    console.warn("Warning: no .json files found in content/products/");
    fs.writeFileSync(OUTPUT_FILE, "[]", "utf8");
    process.exit(0);
  }

  // 1. Products
  const products = [];
  for (const { filePath, file, data } of productFiles) {
    const item = await localizeContentFile(filePath, data, ["image", "image_thumb", "image_full"], data.id || path.basename(file, ".json"));

    const imageRefs = (Array.isArray(item.images) ? item.images : [])
      .map(img => (img && typeof img === "object" ? img.image : img))
      .filter(Boolean);
    const primaryImage = imageRefs[0] || item.image || item.image_thumb || "";

    item.image_thumb = resolveWebpThumb(primaryImage);
    item.image_full  = resolveWebpFull(primaryImage);
    item.gallery     = (imageRefs.length ? imageRefs : [primaryImage]).filter(Boolean).map(resolveWebpFull);

    // Clean up empty string prices or parse numeric strings
    if (item.price === "" || (typeof item.price === "string" && item.price.trim() === "")) {
      delete item.price;
    } else if (typeof item.price === "string" && /^\d+$/.test(item.price.trim())) {
      item.price = parseInt(item.price.trim(), 10);
    }

    products.push(item);
  }

  // Sort: newest date_published first; ties fall back to category then id
  const time = p => {
    const t = p.date_published && String(p.date_published).trim() ? new Date(p.date_published).getTime() : 0;
    return isNaN(t) ? 0 : t;
  };
  products.sort((a, b) =>
    (time(b) - time(a)) ||
    String(a.category).localeCompare(String(b.category)) ||
    String(a.id).localeCompare(String(b.id)));

  const publicProducts = products.map(p => {
    const out = {};
    for (const key of PUBLIC_FIELDS) if (p[key] !== undefined && p[key] !== "") out[key] = p[key];
    return out;
  });

  const minJson = JSON.stringify(publicProducts);
  const catalogVersion = sha(minJson);
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(products, null, 2), "utf8");
  fs.writeFileSync(OUTPUT_MIN_FILE, minJson, "utf8");
  fs.writeFileSync(VERSION_FILE, JSON.stringify({ v: catalogVersion }), "utf8");
  console.log(`Built products.json & products.min.json — ${products.length} products (catalog version ${catalogVersion}).`);

  // 2. Categories
  const categories = [];
  for (const { filePath, file, data } of readJsonDir(CATEGORIES_DIR)) {
    const cat = await localizeContentFile(filePath, data, ["image"], `category-${data.id || path.basename(file, ".json")}`);
    if (cat.image) cat.image = resolveWebpThumb(cat.image);
    categories.push(cat);
  }
  categories.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  fs.writeFileSync(CATEGORIES_OUTPUT_FILE, JSON.stringify(categories, null, 2), "utf8");
  console.log(`Built categories.json — ${categories.length} categories.`);

  // 3. Pre-render into index.html
  if (!fs.existsSync(INDEX_HTML_FILE)) return;
  let html = fs.readFileSync(INDEX_HTML_FILE, "utf8");

  const categoriesHtml = categories.map(cat => `
      <div class="category-card" role="button" tabindex="0" data-cat="${escapeHtml(cat.id)}">
        <img src="${escapeHtml(cat.image)}" alt="${escapeHtml(cat.name_en)}" class="category-card-bg" loading="lazy" width="160" height="200" decoding="async">
        <div class="category-card-overlay">
          <h3 class="category-card-title" data-en="${escapeHtml(cat.name_en)}" data-am="${escapeHtml(cat.name_am)}">${escapeHtml(cat.name_am)}</h3>
        </div>
      </div>`).join("\n");

  const allTabs = [{ id: "all", name_en: "All Products", name_am: "ሁሉም ምርቶች" }, ...categories];
  const tabsHtml = allTabs.map((cat, idx) => `
        <button class="filter-tab ${idx === 0 ? "active" : ""}" data-cat="${escapeHtml(cat.id)}" data-en="${escapeHtml(cat.name_en)}" data-am="${escapeHtml(cat.name_am)}">${escapeHtml(cat.name_am)}</button>`).join("\n");

  const productsHtml = publicProducts.map((prod, idx) => {
    const nameEn = prod.name_en || "";
    const nameAm = prod.name_am || prod.name_en || "";
    const tagEn = prod.tag_en || "";
    const tagAm = prod.tag_am || tagEn;

    const priceTextRawEn = prod.price_display_en;
    const priceTextRawAm = prod.price_display_am || prod.price_display_en;
    const priceTextEn = priceTextRawEn || "Contact for price";
    const priceTextAm = priceTextRawAm || "ያግኙን";
    const hasFromEn = priceTextRawEn && /^from\b/i.test(priceTextRawEn.trim());
    const hasFromAm = priceTextRawAm && priceTextRawAm.trim().startsWith("ከ");
    const priceLabelEn = (prod.price_type === "tiered" && priceTextRawEn && !hasFromEn) ? "From " : "";
    const priceLabelAm = (prod.price_type === "tiered" && priceTextRawAm && !hasFromAm) ? "ከ " : "";

    const isNegotiable = prod.negotiable !== false;
    const negEn = isNegotiable ? "Negotiable" : "Fixed Price";
    const negAm = isNegotiable ? "ድርድር አለው" : "የማይቀየር ዋጋ";
    const negColor = isNegotiable ? "#10b981" : "#94a3b8";

    const thumbImg = prod.image_thumb || "assets/logo.webp";
    const isPriority = idx < 2;

    return `
      <div class="product-card" tabindex="0" role="button" data-id="${escapeHtml(prod.id)}" data-category="${escapeHtml(prod.category)}">
        <div class="product-card-image-wrap">
          ${tagAm ? `<div class="product-ribbon" data-en="${escapeHtml(tagEn)}" data-am="${escapeHtml(tagAm)}">${escapeHtml(tagAm)}</div>` : ""}
          <img src="${escapeHtml(thumbImg)}" alt="${escapeHtml(nameAm)}" class="product-card-img" ${isPriority ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" width="280" height="280">
          <div class="product-card-overlay">
            <div class="product-card-details">
              <h3 class="product-card-title" data-en="${escapeHtml(nameEn)}" data-am="${escapeHtml(nameAm)}">${escapeHtml(nameAm)}</h3>
              <div class="product-card-footer">
                <span class="product-card-price" data-en="${escapeHtml(priceLabelEn + priceTextEn)}" data-am="${escapeHtml(priceLabelAm + priceTextAm)}">${escapeHtml(priceLabelAm + priceTextAm)}</span>
                <span class="product-card-neg" style="color: ${negColor};" data-en="${negEn}" data-am="${negAm}">${negAm}</span>
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }).join("\n");

  // Function replacements so "$" in content is never treated as a regex token.
  const replaceBlock = (name, body, indent) => {
    const re = new RegExp(`<!-- ${name}_START -->[\\s\\S]*?<!-- ${name}_END -->`);
    if (!re.test(html)) {
      console.error(`ERROR: index.html is missing the <!-- ${name}_START --> / <!-- ${name}_END --> markers.`);
      process.exit(1);
    }
    html = html.replace(re, () => `<!-- ${name}_START -->\n${body}\n${indent}<!-- ${name}_END -->`);
  };
  replaceBlock("SSR_CATEGORIES", categoriesHtml, "    ");
  replaceBlock("SSR_TABS", tabsHtml, "      ");
  replaceBlock("SSR_PRODUCTS", productsHtml, "    ");

  const inlinedDataScript = `<script id="initial-products-data" type="application/json" data-version="${catalogVersion}">${scriptSafeJson(publicProducts)}</script>`;
  const inlineRe = /<script id="initial-products-data"[^>]*>[\s\S]*?<\/script>/;
  if (inlineRe.test(html)) {
    html = html.replace(inlineRe, () => inlinedDataScript);
  } else {
    html = html.replace("<!-- Javascript Logic -->", () => `${inlinedDataScript}\n  <!-- Javascript Logic -->`);
  }

  // 4. Cache-busting: version CSS/JS by content so long-lived caches are safe.
  const assetVersion = sha(fs.readFileSync(path.join(ROOT, "app.js")) + fs.readFileSync(path.join(ROOT, "index.css")), 8);
  html = html
    .replace(/index\.css\?v=[\w-]+/g, `index.css?v=${assetVersion}`)
    .replace(/app\.js\?v=[\w-]+/g, `app.js?v=${assetVersion}`);
  fs.writeFileSync(INDEX_HTML_FILE, html, "utf8");

  if (fs.existsSync(SW_FILE)) {
    const sw = fs.readFileSync(SW_FILE, "utf8")
      .replace(/const ASSET_VERSION = '[^']*';/, `const ASSET_VERSION = '${assetVersion}';`);
    fs.writeFileSync(SW_FILE, sw, "utf8");
  }

  console.log(`Pre-rendered index.html (asset version ${assetVersion}).`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
