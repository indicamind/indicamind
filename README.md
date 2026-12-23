# Indica Mind

A responsive Angular portfolio for Indica Mind's independent projects:

- **FocusGuard** — website limits and focus blocks for Chrome and Firefox.
- **URL Redirect** — remote-to-local URL mappings for Chrome.
- **India History** — a website exploring India's past.

## Develop

Requires Node.js 20.19+ and npm.

```sh
npm install
npm start
```

Open `http://127.0.0.1:4300`. The explicit address and separate port avoid conflicts with other Angular apps on localhost. `npm run dev` also starts the site. Build with `npm run build`. Deploy `dist/indica-mind/browser` to a static host. For a subdirectory deployment, run `npm run build -- --base-href /your-subdirectory/`.

Projects are organized into five visible platform sections: Chrome extensions, websites, Firefox extensions, Android apps, and iOS apps. Chrome lists FocusGuard and URL Redirect; Firefox lists FocusGuard; websites lists India History. Android and iOS are marked as coming soon with no download links. Category navigation links directly to each section, with a sidebar on desktop and wrapped navigation on mobile. All supplied product links are included.

Content: `src/app.html`. Styling: `src/styles.css`. Component state and store links: `src/main.ts`. Fonts and the photograph are served locally.

## Asset credits

The Hawa Mahal photograph is from [Unsplash](https://images.unsplash.com/photo-1477587458883-47145ed94245). DM Sans is from Google Fonts, distributed under the SIL Open Font License. The license is in `public/assets/licenses`.
