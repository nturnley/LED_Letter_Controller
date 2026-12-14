# LED_Letter_Controller

A browser UI for controlling LED letters, hosted on GitHub Pages.
Plain HTML, CSS and JavaScript with no build step.

## Structure

```
index.html       page shell
css/styles.css   styles
js/main.js       app entry point (ES module)
assets/          images and other static files
.nojekyll        serve files as-is on GitHub Pages
```

Use relative paths (`css/...`, not `/css/...`): the site is served from
`/LED_Letter_Controller/`.

## Run locally

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Opening `index.html` directly from disk
won't work because browsers block ES modules on `file://`.

## Deploy

In the repository's **Settings → Pages**, choose **Deploy from a branch**,
then `main` and `/ (root)`. Every push to `main` then publishes to
<https://nturnley.github.io/LED_Letter_Controller/>.
