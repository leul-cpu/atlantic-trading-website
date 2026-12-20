# Atlantic Trading Website

A modern, static e-commerce storefront for Atlantic Trading PLC. It features a responsive grid, dual-language support (English and Amharic), product search and filtering, and a direct-to-Telegram order flow.

## 🛠 Tech Stack

- **Frontend:** HTML, Vanilla CSS, Vanilla JavaScript (No heavy frameworks)
- **Content Management:** Decap CMS (v3)
- **Data Storage:** JSON files committed directly to the GitHub repository
- **Hosting:** GitHub Pages
- **Image Processing:** Automated via GitHub Actions (Python script using Pillow)

---

## 📦 How to Manage Products (Admin Guide)

You don't need to touch any code to add or edit products. Everything is managed through a beautiful admin dashboard!

1. Go to the Admin Dashboard: [https://chimerical-swan-9d4302.netlify.app/admin/](https://chimerical-swan-9d4302.netlify.app/admin/)
2. Click **"Login with GitHub"**
3. Once inside, you can:
   - Create new products
   - Edit existing product details (prices, features, descriptions)
   - Upload new product photos (just upload standard JPGs or PNGs)

### What happens when you hit "Publish"?

When you save a product in the CMS, it automatically commits the changes to the `main` branch of this repository. This triggers a GitHub Action in the background that:
1. Saves any image you pasted or linked from another website (via "Insert from URL") as a real file in `assets/products/`, so the site never depends on other websites' images.
2. Converts your uploaded images into optimized WebP format (a 480px thumbnail for the product cards and a 960px version for the product gallery).
3. Compiles all product data into `products.json` / `products.min.json` and pre-renders the product cards into `index.html`.
4. Deploys the updated site to GitHub Pages (only the files the site needs; original photos stay in the repository).

**Tip:** uploading the real photo gives the best quality. Images copied from Google search results are often tiny thumbnails and look blurry.

**Note:** It takes about 1-2 minutes for the GitHub Action to finish processing images and deploying the site. If you don't see your changes immediately on the live site, just wait a minute and refresh!

---

## 💻 Local Development

If you want to run the site locally to test code or CSS changes:

1. Clone the repository:
   ```bash
   git clone https://github.com/leul-cpu/atlantic-trading-website.git
   cd atlantic-trading-website
   ```

2. Run a local server. You can use Python or Node:
   ```bash
   # Using Python 3
   python -m http.server 8000
   ```
   *Then visit `http://localhost:8000` in your browser.*

### Re-building the JSON locally
If you manually edit a product JSON file inside `content/products/` while testing locally, you must run the build script to update the master `products.json` file:

```bash
node build.js            # also downloads images linked from other websites
node build.js --offline  # skip those downloads
python scripts/optimize-product-images.py   # make WebP copies of new photos (needs: pip install pillow)
```

*(You do NOT need to do this when using the CMS — GitHub Actions handles this automatically!)*

---

## 🗂 Project Structure

```text
├── index.html            # Main storefront HTML
├── index.css             # Main stylesheet
├── app.js                # Frontend logic (Search, Filters, Modal, JSON fetching)
├── products.json         # Auto-generated file containing ALL products
├── build.js              # Collects images, compiles products.json, pre-renders index.html
├── scripts/              # Image optimizer and deploy staging script
├── content/
│   └── products/         # Individual JSON files for each product managed by the CMS
├── assets/
│   └── products/         # Product images (optimized webp files)
├── admin/
│   ├── index.html        # Decap CMS entry point
│   └── config.yml        # Decap CMS schema and configuration
└── .github/
    └── workflows/
        └── build.yml     # The automation pipeline
```

---

## 🔒 Security notes

- All product text from the CMS is HTML-escaped when it is put on the page, and only `http(s)` links are accepted for TikTok reviews.
- `index.html` has a Content-Security-Policy: only the site's own scripts and Google Analytics can run. Do not add inline `onclick="..."` attributes or inline `<script>` blocks; add event handling in `app.js` instead (see `initEventHandlers`).
- GitHub Actions are pinned to exact commit hashes in `.github/workflows/build.yml`.

### Upgrading the CMS

`admin/index.html` loads Decap CMS at an exact version with an integrity hash, because the admin page holds a GitHub login that can change the repository. To upgrade, pick the new version and compute its hash:

```bash
V=3.20.0   # the new version
npm pack decap-cms@$V && tar xzf decap-cms-$V.tgz package/dist/decap-cms.js
echo "sha384-$(openssl dgst -sha384 -binary package/dist/decap-cms.js | base64 -w0)"
```

Then update both the version in the `src` URL and the `integrity` value.
