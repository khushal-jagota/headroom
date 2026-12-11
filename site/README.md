# Landing page

`index.html` is the Panels landing page. It is one self-contained file: the font, pictures and script are inside it, and it makes no outside requests. Open it in a browser, or serve this folder with any static server.

The file is the source of truth. Its colour, radius, space and font values match `assets/tokens.css`. The one departure is the marketing headline and subline, which use display type outside the app's type scale.

The "Get Panels" button opens the official installation guide.

## Publish on GitHub Pages

After the repository rename, publish the approved `site/` folder on the
`gh-pages` branch with `git subtree push --prefix site origin gh-pages`.
Set the GitHub Pages source to the root of that branch. Use the public address
shown in Pages settings. Check the landing page and `privacy.html` over HTTPS
while signed out. Use the privacy page address in TestFlight Test Information.

Publish from the approved revision that contains the matching links. When the
public beta opens, publish again so the landing page carries the live invite.
