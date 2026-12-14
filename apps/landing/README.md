# Squirrel product site

Run `node apps/landing/capture-cover.mjs` with the same browser settings as the share cards to export the unbranded 2400 × 600 northern lights cover as PNG and JPEG under `dist/`.

After building the site, run `python scripts/package-landing.py` from the repository root. Extract `dist/Squirrel-Landingpage-mit-Demo.zip` at the web root so that `squirrel/index.html`, `squirrel/de.html` and `squirrel/demo/index.html` are accessible. If the server already has a `squirrel/` directory, copy the contents of the extracted folder into it. The ZIP includes the standalone demo, videos, local assets, project license and React notices. A folder index must serve `index.html`. No Squirrel database or server is included.

The voluntary support section links to [LeafyPaw on Buy Me a Coffee](https://buymeacoffee.com/leafypaw) in both languages. The site loads no external payment widget.

The **Live demo** button opens [a standalone browser sandbox](../web/demo/README.md) at the relative URL `demo/`. When opened directly from disk, the link includes `index.html`.

Run `node apps/landing/build.mjs` from the repository root. Open `apps/landing/dist/index.html` for English or `de.html` for German. The build reuses the app logos and the synthetic demo recordings from the main README. No API, tracking or external assets are needed.

For a static host, serve only the generated `dist` directory with MP4 support. Before going public, verify the [repository](https://github.com/JekoDev/Squirrel) is accessible to the intended audience, update the private-preview wording in both languages and retest mobile navigation, reduced motion and all three clips.

Set `SQUIRREL_TEST_CHROME` to the Chrome executable and run `node apps/landing/check.mjs` to check mobile and desktop widths, reduced motion and playback in both languages.
Run `node apps/landing/check-demo.mjs` with the same setting and Playwright Core available locally or via an absolute module path in `PW_LIB`. This checks concurrent tabs, reset, persistence, file access and network isolation.

Deploy the contents of `dist` under [leafy-paw.com/squirrel/](https://leafy-paw.com/squirrel/) with directory indexes and a trailing slash. Check [German](https://leafy-paw.com/squirrel/de.html) and the [live demo](https://leafy-paw.com/squirrel/demo/) from a signed-out browser before removing the preview notice. Use a separate static site origin from production Squirrel.

## Search and link previews

The two product pages have localized metadata, WebApplication JSON-LD and a [sitemap](https://leafy-paw.com/squirrel/sitemap.xml). Both demo languages carry preview tags and request no indexing. Search crawlers should be able to read these tags. Keep domain-wide robots rules at the domain root. Add the sitemap URL to the existing host configuration or submit it in the site's search console.

Run `node apps/landing/capture-cards.mjs` with the same Chrome and Playwright settings as the demo check to refresh the 1200 × 630 artwork. The published files are the smaller JPEGs. After deployment verify anonymous HTTPS access to both images with the correct image/jpeg response type and test sharing fresh URLs in WhatsApp and Discord. Local checks cover markup, links and decoded dimensions. Messenger rendering and cached previews require a public URL.
