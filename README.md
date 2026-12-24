# Indica Mind / Indica Studio

Indica Mind is a static Angular portfolio with **Indica Studio**, a local video editor, at `/video-editor`. Video, drawing, whiteboard scenes and trimming share one preview, timeline and export window. Earlier bookmarks for `/whiteboard-video`, `/whiteboard-video/whiteboard` and `/video-editor/whiteboard` open the same editor.

The editor has no backend, accounts, telemetry, cloud storage, or remote media processing. It uses browser IndexedDB, Canvas, Web Audio, WebCodecs, MediaRecorder, and Mediabunny. Imported files stay on the device.

## Run

Requires Node.js 20.19+ and npm.

```sh
npm ci
npm start
```

Open <http://127.0.0.1:4300/video-editor>. Both the portfolio and editor use this one static development server. `npm run dev` is an alias.

## Working with whiteboards and video

1. Choose **Whiteboard → Images to whiteboard** to append one scene per image to your selected video track. Check **Combine images on one board** to reveal several images in sequence in one scene. Choose **Draw a scene** to start with a blank board.
2. Select a scene to add or reorder images. Use **Draw on preview** to sketch with a mouse, pen or touch. Undo removes a stroke. Replay shows the images followed by your drawing. The preview displays the full board while the pen is active.
3. Select footage or an image and choose **Draw over selected clip** to add a transparent board on a higher track with matching timing. The source stays editable. You can also turn a still image into a whiteboard scene in place.
4. Use the inspector to change the paper, custom background, hand, transparency and reveal time. A shorter reveal leaves the finished artwork visible. **Fit this track’s boards to audio** adjusts the scene durations up to the last audio clip’s end, preserving gaps and the length of other footage. Separate overlapping clips on the track first.
5. Cut video with the timeline handles or the inspector’s source in and out fields. **Preview cut** and **Export range** use that clip’s time span with the other visible and audible layers included. **Export film** defaults to the whole project.

Use **Projects → Your whiteboard projects** to import an editable copy from the old whiteboard store. Originals stay untouched in this browser.

## Editing

- **Media library:** import multiple video, image, and audio files; search and filter; drag media onto tracks or add from the library. Originals are preserved.
- **Multitrack timeline:** layered video/image/title tracks and independent audio tracks; move and resize clips; split at the playhead; duplicate; copy/paste; multiselect; delete or ripple delete; close track gaps; zoom, fit, snap, and markers. Tracks can be hidden, muted, locked, reordered, or removed when empty.
- **Trimming and speed:** nondestructive source in points, duration, and 0.25×–4× playback. Splits and trims preserve source positions. The inspector provides precise numeric controls alongside pointer gestures.
- **Composition:** position, scale, rotation, opacity, flip, contain/cover, and crop. Drag the selected layer in the preview to reposition it.
- **Titles and graphics:** editable multiline titles, lower thirds, chapter cards, captions, font/weight/alignment/color, background boxes, shadows, outlines, shapes, and color cards. Import SRT/VTT captions and export text layers as SRT.
- **Effects and motion:** brightness, contrast, saturation, blur, look presets, visual fades, overlapping cross dissolves, motion presets, and transform/opacity keyframes.
- **Audio:** overlapping tracks, real waveforms, per-clip volume, mute, pan, fades, source trim, and speed. Video audio can be detached to an audio track. Preview and export use the same audio scheduling rules. Playback-rate changes also affect pitch.
- **Capture:** record microphone narration, camera video, or the screen with available system audio and an optional microphone. Browser permission is required. Recordings become local source media and timeline clips.
- **Project management:** independently autosaved local projects, undo/redo history, portable `.ivideo` backups containing all source media and edits, and backup restore as a new project.
- **Output:** landscape, portrait, square, social, classic, and 4K canvases; 24/25/30/60 fps; PNG frame snapshots; WebM or MP4 export, adjustable bitrate, export ranges, progress, and cancellation. A shared compositor renders preview and export.

Use **?** in the editor for shortcuts. Space plays/pauses, S splits, Delete removes selected clips, M adds a marker, arrows step frames, and Ctrl/⌘ Z undoes. Shift-click selects multiple clips; Ctrl/⌘ C/V copies/pastes at the playhead; Ctrl/⌘ D duplicates.

## Local storage and backups

Projects belong to the exact browser origin, including hostname and port. Keep using the same address to see the same projects. Existing standalone projects on port 4200 remain in that origin's browser storage; ports 4200 and 4300 cannot share IndexedDB automatically.

Use **Projects → Download project backup** to keep portable copies. A backup includes the source files and editing instructions. Clearing site data removes local projects. Restoring a backup creates a new copy and does not overwrite another project.

## Offline use

The **production build** includes a service worker and an installable app manifest. After the first visit, the app caches its complete static shell, including the editor and encoder modules. It can then reopen, edit, save, back up, and export with the browser offline. No processing server needs to remain connected. Development mode does not install a service worker.

Updates wait for existing app tabs to close, so an active edit is never forcibly reloaded. Service-worker caches contain application assets only; user media stays in IndexedDB.

## Browser capabilities

Chrome or Edge is recommended. Import/export formats depend on installed browser codecs. MP4 needs H.264 and, when audio is present, AAC encoding support. WebM selects a compatible VP9/VP8 encoder. Automatic export uses WebCodecs where supported; WebM also has a real-time MediaRecorder mode. Unsupported media or encoding errors are reported rather than silently dropping source audio.

Screen capture and microphone/camera recording require a secure origin such as localhost and browser permission. System audio capture depends on the browser and selected sharing source. Video dimensions, overlapping layers, long sources, audio decoding, and 4K exports are bounded by available memory and storage. Audio decoding and mixing have explicit memory limits. This implementation does not provide automatic speech transcription, motion tracking, stabilization, or cloud collaboration.

## Validate

Start the development server, then run:

```sh
npm test
npm run build
npm run test:offline
npm run format:check
```

Browser tests use an isolated profile and Google Chrome by default. To use an installed Chromium executable or another running server:

```sh
PLAYWRIGHT_EXECUTABLE_PATH=/path/to/chromium TEST_BASE_URL=http://127.0.0.1:4300 npm test
```

The checks cover timeline/source math, audio scheduling, whiteboard/cutter compatibility, editing gestures, undo/redo, keyframes, captions, storage, portable backups, export resolution/range, preview/export frame agreement, error recovery, and responsive layouts. The production offline test uses a temporary static file server, disconnects the browser from the network, then verifies editing, saving, reload, export, and backup. Test footage is silent. Reports, screenshots, and downloads go in `test-results/`, which is excluded from Git.

## Build and deploy

```sh
npm run build
```

Deploy `dist/indica-mind/browser` to any static host. Serve `index.html` for application routes such as `/video-editor`. Serve `sw.js` and `offline-manifest.json` with revalidation; hashed JS/CSS can be cached long term. `postbuild` generates the offline manifest and versions the service worker against the built assets.

For a subdirectory, use `npm run build -- --base-href /your-subdirectory/` and configure the SPA fallback within that directory. All assets and the service worker resolve against Angular's base URL.

## Source

- `src/editor/model.ts`: timeline, trims/splits, keyframe interpolation, subtitles, and project validation.
- `src/editor/editor.*`: editor state, history, gestures, recording, and interface.
- `src/editor/compositor.ts`: shared visual rendering.
- `src/editor/media.ts`: local decoding, media lifecycle, waveforms, and audio scheduling.
- `src/editor/exporter.ts`: offline and real-time export with cancellation and resource cleanup.
- `src/editor/storage.ts`: IndexedDB and portable backups.
- `src/editor/whiteboard.ts` handles board coordinates, styles and narration timing.
- `src/whiteboard/project-store.ts` reads earlier whiteboard projects for import.
- `src/portfolio/`: portfolio content and styles.
- `scripts/prepare-offline.cjs`, `public/sw.js`: production offline shell.
- `tests/`: math, browser, project compatibility, and offline checks.

Local source snapshots before migration and before the editor expansion are kept in `.migration-backups/` and excluded from Git. The original standalone `whiteboard-video` folder has been removed.

## Asset credits

The Hawa Mahal photograph is from [Unsplash](https://images.unsplash.com/photo-1477587458883-47145ed94245). DM Sans is from Google Fonts, distributed under the SIL Open Font License in `public/assets/licenses/`. Original whiteboard hand artwork is served from `public/assets/whiteboard/`.
