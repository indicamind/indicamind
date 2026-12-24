const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const esbuild = require("esbuild");
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;
(async () => {
  await fs.mkdir("test-results", { recursive: true });
  for (const name of ["model", "media", "whiteboard"])
    await esbuild.build({
      entryPoints: ["src/editor/" + name + ".ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: "test-results/" + name + ".cjs",
      external: ["mediabunny"],
      logLevel: "silent",
    });
  const m = require(path.resolve("test-results/model.cjs"));
  const c = { ...m.newClip("video", "v1", 5, 6), inPoint: 2, speed: 1.5 };
  const [left, right] = m.splitClip(c, 7);
  assert.equal(left.duration, 2);
  assert.equal(right.duration, 4);
  assert.equal(right.inPoint, 5);
  for (const time of [7, 8, 10])
    assert.equal(m.sourceTime(right, time), m.sourceTime(c, time));
  assert.equal(m.splitClip(c, 5), undefined);
  assert.equal(m.splitClip(c, 11), undefined);
  const trimmed = m.trimClip(c, "left", 2, 20);
  assert.equal(trimmed.start, 7);
  assert.equal(trimmed.inPoint, 5);
  assert.equal(trimmed.duration, 4);
  assert.equal(m.trimClip(c, "right", 50, 14).duration, 8);
  assert.equal(m.trimClip(c, "left", -100, 20).inPoint, 0);
  const still = m.trimClip(m.newClip("image", "v1", 4, 3), "left", -2);
  assert.equal(still.start, 2);
  assert.equal(still.duration, 5);
  const board = m.newClip("whiteboard", "v1", 0, 8);
  const [b1, b2] = m.splitClip(board, 3);
  assert.equal(b1.revealDuration, 8);
  assert.equal(b2.revealDuration, 8);
  assert.equal(b2.inPoint, 3);
  assert.equal((b2.inPoint + 2 * b2.speed) / b2.revealDuration, 5 / 8);
  const { boardPoint, fitBoardsToAudio } = require(
    path.resolve("test-results/whiteboard.cjs"),
  );
  assert.deepEqual(
    boardPoint({ ...board, flipX: true }, 0, 0.25, 0.75, 16 / 9),
    [0.75, 0.75],
  );
  const rotated = boardPoint({ ...board, rotation: 90 }, 0, 0.5, 1, 2);
  assert.ok(
    Math.abs(rotated[0] - 0.75) < 1e-9 && Math.abs(rotated[1] - 0.5) < 1e-9,
  );
  const lane = {
    ...m.emptyProject(),
    clips: [
      b1,
      b2,
      m.newClip("video", "v1", 8, 2),
      m.newClip("audio", "a", 0, 18),
    ],
  };
  const fitted = fitBoardsToAudio(lane, "v1");
  assert.deepEqual(
    fitted.map((c) => [c.start, c.duration]),
    [
      [0, 6],
      [6, 10],
      [16, 2],
      [0, 18],
    ],
  );
  assert.equal(fitted[1].inPoint / fitted[1].revealDuration, 3 / 8);
  assert.throws(
    () => fitBoardsToAudio({ ...lane, clips: [board] }, "v1"),
    /audio/,
  );
  assert.throws(
    () => fitBoardsToAudio({ ...lane, clips: [...lane.clips, board] }, "v1"),
    /overlapping/,
  );
  const animated = {
    ...m.newClip("image", "v1", 0, 10),
    keyframes: [
      { time: 0, x: 10, y: 20, scale: 1, rotation: 0, opacity: 0 },
      { time: 10, x: 90, y: 80, scale: 2, rotation: 180, opacity: 1 },
    ],
  };
  const middle = m.transformAt(animated, 5);
  assert.equal(middle.x, 50);
  assert.equal(middle.scale, 1.5);
  assert.equal(middle.opacity, 0.5);
  const [a1, a2] = m.splitClip(animated, 4);
  assert.deepEqual(m.transformAt(a1, 4), m.transformAt(a2, 0));
  for (const key of ["x", "y", "scale", "rotation", "opacity"])
    assert.ok(
      Math.abs(m.transformAt(a2, 3)[key] - m.transformAt(animated, 7)[key]) <
        1e-10,
    );
  assert.equal(m.snapTime(2.08, [0, 2, 4], 0.1), 2);
  assert.equal(m.snapTime(2.2, [0, 2, 4], 0.1), 2.2);
  assert.equal(m.envelope(0.5, 4, 1, 1), 0.5);
  assert.equal(m.envelope(3.5, 4, 1, 1), 0.5);
  assert.equal(m.envelope(2, 4, 1, 1), 1);
  const subs = m.parseSubtitles(
    "WEBVTT\n\n00:01.250 --> 00:03.500\n<b>Hello</b> world\n\n2\n00:00:04,000 --> 00:00:05,000\nSecond line",
  );
  assert.deepEqual(subs, [
    { start: 1.25, end: 3.5, text: "Hello world" },
    { start: 4, end: 5, text: "Second line" },
  ]);
  const p = m.emptyProject("Test film");
  const asset = {
    id: "video",
    name: "Uploaded video",
    kind: "video",
    blob: new Blob(["existing source fixture"]),
    duration: 12,
    width: 1280,
    height: 720,
    hasAudio: true,
  };
  p.media = [asset];
  p.clips = [
    { ...m.newClip("video", p.tracks[0].id), mediaId: asset.id },
    { ...m.newClip("audio", p.tracks[3].id), mediaId: asset.id },
  ];
  assert.equal(m.validateProject(p).clips.length, 2);
  p.clips[0].speed = Infinity;
  p.clips[0].opacity = 200;
  p.settings.width = Number.NaN;
  const valid = m.validateProject(p);
  assert.equal(valid.clips[0].speed, 1);
  assert.equal(valid.clips[0].opacity, 1);
  assert.equal(valid.settings.width, 1920);
  assert.throws(() => m.validateProject({ ...p, media: [] }), /missing media/);
  assert.throws(
    () => m.validateProject({ ...p, tracks: [p.tracks[0], p.tracks[0]] }),
    /Duplicate/,
  );
  const { scheduleAudio } = require(path.resolve("test-results/media.cjs"));
  const events = [],
    sources = [];
  const context = {
    createBufferSource() {
      const source = {
        playbackRate: { value: 1 },
        connect(node) {
          return node;
        },
        start(...args) {
          source.startArgs = args;
        },
        stop(...args) {
          source.stopArgs = args;
        },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      return {
        gain: {
          setValueAtTime(...args) {
            events.push(["set", ...args]);
          },
          linearRampToValueAtTime(...args) {
            events.push(["ramp", ...args]);
          },
        },
        connect(node) {
          return node;
        },
      };
    },
    createStereoPanner() {
      return {
        pan: { value: 0 },
        connect(node) {
          return node;
        },
      };
    },
  };
  p.clips = [
    {
      ...m.newClip("audio", p.tracks[3].id, 5, 4),
      mediaId: asset.id,
      inPoint: 3,
      speed: 2,
      volume: 0.8,
      audioFadeIn: 2,
      audioFadeOut: 2,
    },
  ];
  await scheduleAudio(
    p,
    { audio: async () => ({ duration: 12 }) },
    context,
    {},
    6,
    9,
    10,
  );
  assert.deepEqual(sources[0].startArgs, [10, 5, 6]);
  assert.equal(sources[0].playbackRate.value, 2);
  assert.deepEqual(events, [
    ["set", 0.4, 10],
    ["ramp", 0.8, 11],
    ["ramp", 0, 13],
  ]);
  p.tracks[3].muted = true;
  const count = sources.length;
  await scheduleAudio(
    p,
    {
      audio: async () => {
        throw new Error("Muted audio must not be read");
      },
    },
    context,
    {},
    0,
    10,
    0,
  );
  assert.equal(sources.length, count);
  const sequence = [
    m.newClip("image", "v", 0, 2),
    m.newClip("image", "v", 2, 2),
    m.newClip("image", "v", 4, 2),
  ];
  const transition = m.dissolveClips(sequence, sequence[0].id);
  assert.deepEqual(
    transition.map((c) => c.start),
    [0, 1.5, 3.5],
  );
  assert.equal(transition[1].fadeIn, 0.5);
  assert.deepEqual(
    m.closeTrackGaps(transition, "v").map((c) => c.start),
    [0, 1.5, 3.5],
  );
  const gaps = [
    { ...sequence[0], start: 2 },
    { ...sequence[1], start: 5 },
    { ...sequence[2], start: 6.5 },
  ];
  assert.deepEqual(
    m.closeTrackGaps(gaps, "v").map((c) => c.start),
    [0, 2, 3.5],
  );
  console.log(
    "PASS: source-correct split/trim, whiteboard continuity, keyframe continuity, snapping, fades, subtitles, backup validation, audio offsets/speed/gain, and track mute.",
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
