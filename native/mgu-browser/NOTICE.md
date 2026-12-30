# Browser runtime (HT fix)

This is the runtime component of [pllanaio/mgu-browser](https://github.com/pllanaio/mgu-browser) 0.16.1, copied from its
release `v0.16.1` (`mgu-browser@0.16.1.tgz`), MIT licence, see `LICENSE`. The program files (`audio-bridge`, `backend-launch`,
`browser-launch`, `*.node`, `libjpeg.so.62`) are the unchanged files of that release; their sources are in that repository.

One change, in `backend/browser_permissions.js`: new targets are no longer paused at the start
(`waitForDebuggerOnStart: false`). Chromium 156 paused the page's dedicated workers too, although the filter names iframes
only, and nobody resumed them: players that unpack in a worker, such as hls.js, stayed at 0:00.
