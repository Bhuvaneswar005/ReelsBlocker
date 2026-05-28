# Instagram Reels Blocker

A lightweight Firefox-compatible Manifest V3 WebExtension that hides Instagram Reels entry points and Reel content on `https://www.instagram.com/*`.

## Folder Structure

```text
.
|-- manifest.json
|-- background.js
|-- content.js
|-- content.css
`-- README.md
```

## What It Blocks

- Left/sidebar, mobile bottom, and top navigation links labeled `Reels` or pointing to `/reels/`
- Direct Reel routes such as `/reel/...` and `/reels/...`
- Feed cards containing Reel permalinks
- Explore tiles and sections where Reel links dominate
- Reels dialogs, overlays, and popups when detectable
- Autoplay for videos inside blocked Reel contexts

Normal posts, profiles, stories, DMs, and messaging are intentionally left alone unless their DOM container has a strong Reel signal.

## Allowed Reels

The extension allows two Reel cases:

- Single Reel pages from accounts you follow, based on Instagram's visible author controls.
- Single Reel links opened from Direct messages.

Because Instagram does not expose a stable "is followed" API to content scripts, followed-author detection is DOM-based. The script waits briefly for author controls to render. If it sees a visible `Follow` or `Follow back` control, it blocks the Reel. If it sees `Following`, or if the Reel content has loaded and no follow control appears before the timeout, it allows the Reel.

## Settings

Edit the `SETTINGS` constant in `content.js`:

```js
const SETTINGS = {
  redirectReels: true,
  hideExploreReels: true,
  showBlockedToast: true,
  allowFollowedReels: true,
  allowSharedReelsInMessages: true,
  followStateCheckTimeoutMs: 2500,
  sharedReelAllowMinutes: 30,
  allowUnknownFollowStateAfterTimeout: true
};
```

`redirectReels` sends Reel routes back to Instagram home. If set to `false`, the content script shows a minimal blocked overlay instead.

## Firefox Temporary Installation

1. Open Firefox.
2. Go to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**.
4. Select this folder's `manifest.json`.
5. Visit `https://www.instagram.com/`.

Temporary add-ons are removed when Firefox restarts.

## Packaging

Create a zip from the files in this directory, not from the parent directory:

```powershell
Compress-Archive -Path manifest.json,content.js,content.css,background.js,README.md -DestinationPath instagram-reels-blocker.zip -Force
```

For unsigned local testing, load the zip or `manifest.json` through `about:debugging`. For distribution as an `.xpi`, submit the zip to Mozilla Add-ons for signing.

## How Route Interception Works

Instagram is a React single-page app, so page changes often happen without a full reload. The content script handles that in three layers:

1. It wraps `history.pushState` and `history.replaceState` when the content-script environment allows it.
2. It listens for `popstate` and `hashchange`.
3. It polls `location.href` every 700 ms as a low-cost fallback for isolated-world SPA changes.

When the current path matches `/reel/...` or `/reels/...`, the extension evaluates the route before blocking:

1. `/reels/` and other general Reels surfaces are blocked.
2. `/reel/...` pages opened from Direct messages are temporarily allowlisted in `sessionStorage`.
3. `/reel/...` pages are allowed when the author appears to be followed.
4. Other single Reel pages are blocked.

Blocked Reel routes pause videos, optionally show a toast, and redirect the URL to Instagram home with `history.replaceState`. If `redirectReels` is disabled, the user stays on the route and sees a lightweight blocked overlay instead.

## Selector Maintenance Notes

Instagram changes DOM structure often, so selectors are centralized in `content.js` under `SELECTORS`.

Prefer resilient signals when updating:

- `href` patterns such as `/reel/` and `/reels/`
- `aria-label` values containing `Reels`
- visible navigation text exactly matching `Reels`
- visible author controls such as `Follow`, `Follow back`, and `Following`
- semantic containers like `article`, `nav`, `role="dialog"`, and `role="listitem"`

Avoid class-name-only selectors. Instagram class names are frequently generated and can change without notice.

## Security And Privacy

- No external backend
- No telemetry or analytics
- No remote scripts
- No `eval`
- No broad permissions
- Host access is limited to `https://www.instagram.com/*`
- Firefox data collection declaration is set to `required: ["none"]`
