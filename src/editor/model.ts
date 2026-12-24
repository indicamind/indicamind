export type MediaKind = "image" | "video" | "audio";
export type ClipKind = MediaKind | "text" | "shape" | "color" | "whiteboard";
export interface MediaAsset {
  id: string;
  name: string;
  kind: MediaKind;
  blob: Blob;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  waveform?: number[];
  thumbnail?: string;
}
export interface Track {
  id: string;
  name: string;
  kind: "visual" | "audio";
  hidden: boolean;
  muted: boolean;
  locked: boolean;
}
export interface Transform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}
export interface Keyframe extends Transform {
  time: number;
}
export interface BoardStroke {
  color: string;
  width: number;
  // Coordinates are fractions of the untransformed board.
  points: [number, number][];
}
export interface Clip extends Transform {
  id: string;
  trackId: string;
  kind: ClipKind;
  name: string;
  mediaId?: string;
  mediaIds?: string[];
  start: number;
  duration: number;
  inPoint: number;
  speed: number;
  fit: "contain" | "cover";
  flipX: boolean;
  flipY: boolean;
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
  brightness: number;
  contrast: number;
  saturation: number;
  blur: number;
  fadeIn: number;
  fadeOut: number;
  volume: number;
  muted: boolean;
  pan: number;
  audioFadeIn: number;
  audioFadeOut: number;
  animation: "none" | "zoom-in" | "zoom-out" | "slide-left" | "slide-up";
  keyframes: Keyframe[];
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  textBackground: string;
  textAlign: "left" | "center" | "right";
  stroke: string;
  strokeWidth: number;
  shadow: boolean;
  shape: "rectangle" | "ellipse" | "arrow";
  shapeWidth: number;
  shapeHeight: number;
  whiteboardBackground: string;
  whiteboardBackgroundMediaId?: string;
  whiteboardPattern: string;
  whiteboardAccent: string;
  whiteboardHand: boolean;
  boardInk?: BoardStroke[];
  transparentBoard?: boolean;
  revealDuration: number;
}
export interface Marker {
  id: string;
  time: number;
  label: string;
}
export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  background: string;
}
export interface EditorProject {
  version: 1;
  id: string;
  name: string;
  updatedAt: number;
  media: MediaAsset[];
  clips: Clip[];
  tracks: Track[];
  markers: Marker[];
  settings: ProjectSettings;
}
export type EditState = Omit<EditorProject, "media" | "updatedAt">;
export const uid = (): string => crypto.randomUUID();
export const clamp = (n: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
export const roundTime = (n: number): number => Math.round(n * 1000) / 1000;
export const MIN_CLIP = 1 / 60;
export function newTrack(name: string, kind: Track["kind"] = "visual"): Track {
  return { id: uid(), name, kind, hidden: false, muted: false, locked: false };
}
export function emptyProject(name = "Untitled film"): EditorProject {
  return {
    version: 1,
    id: uid(),
    name,
    updatedAt: Date.now(),
    media: [],
    clips: [],
    tracks: [
      newTrack("Video 1"),
      newTrack("Overlay 2"),
      newTrack("Titles"),
      newTrack("Audio 1", "audio"),
    ],
    markers: [],
    settings: { width: 1920, height: 1080, fps: 30, background: "#10141e" },
  };
}
export function newClip(
  kind: ClipKind,
  trackId: string,
  start = 0,
  duration = 5,
): Clip {
  return {
    id: uid(),
    trackId,
    kind,
    name:
      kind === "text"
        ? "Your title"
        : kind === "color"
          ? "Color card"
          : kind === "shape"
            ? "Shape"
            : "Clip",
    start: Math.max(0, start),
    duration: Math.max(MIN_CLIP, duration),
    inPoint: 0,
    speed: 1,
    x: 50,
    y: 50,
    scale: 1,
    rotation: 0,
    opacity: 1,
    fit: "contain",
    flipX: false,
    flipY: false,
    cropLeft: 0,
    cropRight: 0,
    cropTop: 0,
    cropBottom: 0,
    brightness: 1,
    contrast: 1,
    saturation: 1,
    blur: 0,
    fadeIn: 0,
    fadeOut: 0,
    volume: 1,
    muted: false,
    pan: 0,
    audioFadeIn: 0,
    audioFadeOut: 0,
    animation: "none",
    keyframes: [],
    text: "Your title",
    fontFamily: "DM Sans",
    fontSize: 80,
    fontWeight: 700,
    color: "#ffffff",
    textBackground: "transparent",
    textAlign: "center",
    stroke: "#10141e",
    strokeWidth: 0,
    shadow: true,
    shape: "rectangle",
    shapeWidth: 50,
    shapeHeight: 25,
    whiteboardBackground: "#fbfaf5",
    whiteboardHand: true,
    whiteboardPattern: "plain",
    whiteboardAccent: "#7c8b9e",
    revealDuration: 0,
  };
}
export function projectDuration(clips: Clip[]): number {
  return Math.max(0, ...clips.map((c) => c.start + c.duration));
}
export function isActive(clip: Clip, time: number): boolean {
  return (
    time >= clip.start - 0.000001 &&
    time < clip.start + clip.duration - 0.000001
  );
}
export function sourceTime(clip: Clip, time: number): number {
  return clip.inPoint + clamp(time - clip.start, 0, clip.duration) * clip.speed;
}
export function envelope(
  local: number,
  duration: number,
  fadeIn: number,
  fadeOut: number,
): number {
  return clamp(
    Math.min(
      fadeIn > 0 ? local / fadeIn : 1,
      fadeOut > 0 ? (duration - local) / fadeOut : 1,
    ),
    0,
    1,
  );
}
export function transformAt(clip: Clip, local: number): Transform {
  const keys = [...clip.keyframes].sort((a, b) => a.time - b.time);
  let result: Transform = {
    x: clip.x,
    y: clip.y,
    scale: clip.scale,
    rotation: clip.rotation,
    opacity: clip.opacity,
  };
  if (keys.length) {
    const a = [...keys].reverse().find((k) => k.time <= local) ?? keys[0];
    const b = keys.find((k) => k.time >= local) ?? keys[keys.length - 1];
    const t = a === b ? 0 : clamp((local - a.time) / (b.time - a.time), 0, 1);
    result = {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      scale: a.scale + (b.scale - a.scale) * t,
      rotation: a.rotation + (b.rotation - a.rotation) * t,
      opacity: a.opacity + (b.opacity - a.opacity) * t,
    };
  }
  const p = clamp(local / clip.duration, 0, 1);
  if (clip.animation === "zoom-in") result.scale *= 1 + p * 0.16;
  if (clip.animation === "zoom-out") result.scale *= 1.16 - p * 0.16;
  if (clip.animation === "slide-left")
    result.x += (1 - Math.min(1, p * 4)) * 45;
  if (clip.animation === "slide-up") result.y += (1 - Math.min(1, p * 4)) * 45;
  result.opacity *= envelope(local, clip.duration, clip.fadeIn, clip.fadeOut);
  return result;
}
function sliceKeyframes(clip: Clip, from: number, to: number): Keyframe[] {
  if (!clip.keyframes.length) return [];
  // Evaluate without presets/fades: those are applied separately by the compositor.
  const raw = { ...clip, animation: "none" as const, fadeIn: 0, fadeOut: 0 };
  return [
    { time: 0, ...transformAt(raw, from) },
    ...clip.keyframes
      .filter((k) => k.time > from && k.time < to)
      .map((k) => ({ ...k, time: k.time - from })),
    { time: to - from, ...transformAt(raw, to) },
  ];
}
export function splitClip(clip: Clip, at: number): [Clip, Clip] | undefined {
  const local = roundTime(at - clip.start);
  if (local < MIN_CLIP || clip.duration - local < MIN_CLIP) return undefined;
  if (clip.kind === "whiteboard" && !clip.revealDuration)
    clip = { ...clip, revealDuration: clip.duration * clip.speed };
  return [
    {
      ...clip,
      duration: local,
      fadeOut: 0,
      audioFadeOut: 0,
      keyframes: sliceKeyframes(clip, 0, local),
    },
    {
      ...clip,
      id: uid(),
      start: roundTime(at),
      duration: roundTime(clip.duration - local),
      inPoint: roundTime(clip.inPoint + local * clip.speed),
      fadeIn: 0,
      audioFadeIn: 0,
      keyframes: sliceKeyframes(clip, local, clip.duration),
    },
  ];
}
export function trimClip(
  clip: Clip,
  edge: "left" | "right",
  delta: number,
  sourceDuration?: number,
): Clip {
  if (clip.kind === "whiteboard" && !clip.revealDuration)
    clip = { ...clip, revealDuration: clip.duration * clip.speed };
  if (edge === "left") {
    const amount = clamp(
      delta,
      ["video", "audio", "whiteboard"].includes(clip.kind)
        ? Math.max(-clip.start, -clip.inPoint / clip.speed)
        : -clip.start,
      clip.duration - MIN_CLIP,
    );
    return {
      ...clip,
      start: roundTime(clip.start + amount),
      duration: roundTime(clip.duration - amount),
      inPoint: roundTime(clip.inPoint + amount * clip.speed),
      keyframes:
        amount >= 0
          ? sliceKeyframes(clip, amount, clip.duration)
          : clip.keyframes.map((k) => ({ ...k, time: k.time - amount })),
    };
  }
  const max = sourceDuration
    ? Math.max(MIN_CLIP, (sourceDuration - clip.inPoint) / clip.speed)
    : 86400;
  const duration = roundTime(clamp(clip.duration + delta, MIN_CLIP, max));
  return {
    ...clip,
    duration,
    keyframes:
      duration < clip.duration
        ? sliceKeyframes(clip, 0, duration)
        : clip.keyframes,
  };
}
export function snapTime(
  value: number,
  candidates: number[],
  threshold: number,
): number {
  let best = value,
    distance = threshold;
  for (const candidate of candidates)
    if (Math.abs(candidate - value) < distance) {
      best = candidate;
      distance = Math.abs(candidate - value);
    }
  return Math.max(0, roundTime(best));
}
export function formatTime(time: number, fps?: number): string {
  time = Math.max(0, Number.isFinite(time) ? time : 0);
  const h = Math.floor(time / 3600),
    m = Math.floor(time / 60) % 60,
    s = Math.floor(time) % 60;
  const prefix = h ? String(h).padStart(2, "0") + ":" : "";
  return (
    prefix +
    String(m).padStart(2, "0") +
    ":" +
    String(s).padStart(2, "0") +
    (fps
      ? ":" + String(Math.floor((time % 1) * fps + 0.00001)).padStart(2, "0")
      : "")
  );
}
export interface Subtitle {
  start: number;
  end: number;
  text: string;
}
export function parseSubtitles(input: string): Subtitle[] {
  const parse = (stamp: string): number =>
    stamp
      .trim()
      .replace(",", ".")
      .split(":")
      .reduce((n, p) => n * 60 + Number(p), 0);
  const result: Subtitle[] = [];
  for (const block of input
    .replace(/^\uFEFF/, "")
    .replace(/\r/g, "")
    .split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const index = lines.findIndex((line) => line.includes("-->"));
    if (index < 0) continue;
    const match = lines[index].match(/([\d:. ,]+)\s*-->\s*([\d:.,]+)/);
    if (!match) continue;
    const start = parse(match[1]),
      end = parse(match[2]);
    const text = lines
      .slice(index + 1)
      .join("\n")
      .replace(/<[^>]*>/g, "")
      .trim();
    if (
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      start >= 0 &&
      end > start &&
      text
    )
      result.push({ start, end, text });
  }
  return result;
}
export function subtitlesToSrt(clips: Clip[]): string {
  const stamp = (n: number) => {
    const ms = Math.round(n * 1000);
    const h = Math.floor(ms / 3600000),
      m = Math.floor(ms / 60000) % 60,
      s = Math.floor(ms / 1000) % 60;
    return (
      [h, m, s].map((x) => String(x).padStart(2, "0")).join(":") +
      "," +
      String(ms % 1000).padStart(3, "0")
    );
  };
  return (
    clips
      .filter((c) => c.kind === "text")
      .sort((a, b) => a.start - b.start)
      .map(
        (c, i) =>
          String(i + 1) +
          "\n" +
          stamp(c.start) +
          " --> " +
          stamp(c.start + c.duration) +
          "\n" +
          c.text,
      )
      .join("\n\n") + "\n"
  );
}
// Construct known fields on import; project backups never execute code or load remote URLs.
export function validateProject(value: unknown): EditorProject {
  if (!value || typeof value !== "object")
    throw new Error("Invalid project file");
  const raw = value as EditorProject;
  if (
    raw.version !== 1 ||
    !Array.isArray(raw.clips) ||
    !Array.isArray(raw.tracks) ||
    !Array.isArray(raw.media) ||
    !raw.settings
  )
    throw new Error("Unsupported project format");
  if (
    raw.clips.length > 20000 ||
    raw.media.length > 5000 ||
    raw.tracks.length > 100
  )
    throw new Error("Project is too large");
  const finite = (n: unknown, fallback: number, min: number, max: number) =>
    typeof n === "number" && Number.isFinite(n) ? clamp(n, min, max) : fallback;
  const str = (s: unknown, fallback: string, max = 1000) =>
    typeof s === "string" ? s.slice(0, max) : fallback;
  const color = (s: unknown, fallback: string) =>
    typeof s === "string" && /^(#[a-f\d]{3,8}|transparent)$/i.test(s)
      ? s
      : fallback;
  const tracks: Track[] = raw.tracks.map((t) => ({
    id: str(t.id, uid()),
    name: str(t.name, "Track"),
    kind: t.kind === "audio" ? "audio" : "visual",
    hidden: !!t.hidden,
    muted: !!t.muted,
    locked: !!t.locked,
  }));
  if (!tracks.length) tracks.push(newTrack("Video 1"));
  const media: MediaAsset[] = raw.media.map((m) => {
    if (
      !(m.blob instanceof Blob) ||
      !["image", "audio", "video"].includes(m.kind)
    )
      throw new Error("Project contains missing or invalid media");
    return {
      id: str(m.id, uid()),
      name: str(m.name, "Media"),
      kind: m.kind,
      blob: m.blob,
      duration: finite(m.duration, 5, MIN_CLIP, 86400),
      width: finite(m.width, 0, 0, 32768),
      height: finite(m.height, 0, 0, 32768),
      hasAudio: !!m.hasAudio,
      thumbnail:
        typeof m.thumbnail === "string" &&
        /^data:image\/(jpeg|png);base64,/.test(m.thumbnail)
          ? m.thumbnail.slice(0, 200000)
          : undefined,
      waveform: Array.isArray(m.waveform)
        ? m.waveform.slice(0, 180).map((n) => finite(n, 0, 0, 1))
        : undefined,
    };
  });
  if (
    new Set(tracks.map((t) => t.id)).size !== tracks.length ||
    new Set(media.map((m) => m.id)).size !== media.length
  )
    throw new Error("Duplicate asset or track IDs");
  const clips: Clip[] = raw.clips.map((c) => {
    if (
      ![
        "image",
        "video",
        "audio",
        "text",
        "shape",
        "color",
        "whiteboard",
      ].includes(c.kind) ||
      !tracks.some((t) => t.id === c.trackId)
    )
      throw new Error("Invalid timeline clip");
    if (
      ["image", "video", "audio"].includes(c.kind) &&
      !media.some(
        (m) =>
          m.id === c.mediaId &&
          (m.kind === c.kind ||
            (c.kind === "audio" && m.kind === "video" && m.hasAudio)),
      )
    )
      throw new Error("A clip references missing media");
    const v = newClip(
      c.kind,
      c.trackId,
      finite(c.start, 0, 0, 86400),
      finite(c.duration, 5, MIN_CLIP, 86400),
    );
    for (const key of [
      "x",
      "y",
      "scale",
      "rotation",
      "opacity",
      "inPoint",
      "speed",
      "cropLeft",
      "cropRight",
      "cropTop",
      "cropBottom",
      "brightness",
      "contrast",
      "saturation",
      "blur",
      "fadeIn",
      "fadeOut",
      "volume",
      "pan",
      "audioFadeIn",
      "audioFadeOut",
      "fontSize",
      "fontWeight",
      "strokeWidth",
      "shapeWidth",
      "shapeHeight",
      "revealDuration",
    ] as const) {
      const ranges: Partial<Record<keyof Clip, [number, number]>> = {
        x: [-200, 300],
        y: [-200, 300],
        scale: [0.05, 10],
        rotation: [-3600, 3600],
        opacity: [0, 1],
        inPoint: [0, 86400],
        speed: [0.25, 4],
        volume: [0, 2],
        pan: [-1, 1],
        brightness: [0, 3],
        contrast: [0, 3],
        saturation: [0, 3],
        blur: [0, 30],
        fontSize: [8, 500],
        fontWeight: [100, 900],
        strokeWidth: [0, 30],
        shapeWidth: [1, 200],
        shapeHeight: [1, 200],
      };
      const range =
        ranges[key] ?? (key.startsWith("crop") ? [0, 45] : [0, 86400]);
      (v as unknown as Record<string, unknown>)[key] = finite(
        c[key],
        v[key],
        range[0],
        range[1],
      );
    }
    Object.assign(v, {
      id: str(c.id, uid()),
      name: str(c.name, v.name),
      mediaId: c.mediaId,
      mediaIds: Array.isArray(c.mediaIds)
        ? c.mediaIds.filter((id) =>
            media.some((m) => m.id === id && m.kind === "image"),
          )
        : undefined,
      fit: c.fit === "cover" ? "cover" : "contain",
      flipX: !!c.flipX,
      flipY: !!c.flipY,
      muted: !!c.muted,
      shadow: !!c.shadow,
      whiteboardHand: !!c.whiteboardHand,
      transparentBoard: !!c.transparentBoard,
      boardInk:
        c.kind === "whiteboard" && Array.isArray(c.boardInk)
          ? c.boardInk.map((stroke): BoardStroke => {
              if (!Array.isArray(stroke?.points) || !stroke.points.length)
                throw new Error("Invalid whiteboard drawing");
              return {
                color: color(stroke.color, "#20304a"),
                width: finite(stroke.width, 6, 1, 60),
                points: stroke.points.map((point) => [
                  finite(point?.[0], 0, 0, 1),
                  finite(point?.[1], 0, 0, 1),
                ]),
              };
            })
          : undefined,
      whiteboardBackgroundMediaId: media.some(
        (m) => m.id === c.whiteboardBackgroundMediaId && m.kind === "image",
      )
        ? c.whiteboardBackgroundMediaId
        : undefined,
      whiteboardPattern: [
        "plain",
        "paper",
        "dots",
        "lines",
        "grid",
        "chalk",
      ].includes(c.whiteboardPattern)
        ? c.whiteboardPattern
        : "plain",
      whiteboardAccent: color(c.whiteboardAccent, "#7c8b9e"),
      animation: [
        "none",
        "zoom-in",
        "zoom-out",
        "slide-left",
        "slide-up",
      ].includes(c.animation)
        ? c.animation
        : "none",
      text: str(c.text, "Title", 20000),
      fontFamily: ["DM Sans", "Georgia", "monospace"].includes(c.fontFamily)
        ? c.fontFamily
        : "DM Sans",
      color: color(c.color, "#ffffff"),
      textBackground: color(c.textBackground, "transparent"),
      stroke: color(c.stroke, "#10141e"),
      whiteboardBackground: color(c.whiteboardBackground, "#fbfaf5"),
      textAlign: ["left", "center", "right"].includes(c.textAlign)
        ? c.textAlign
        : "center",
      shape: ["rectangle", "ellipse", "arrow"].includes(c.shape)
        ? c.shape
        : "rectangle",
    });
    v.keyframes = Array.isArray(c.keyframes)
      ? c.keyframes
          .slice(0, 1000)
          .map((k) => ({
            time: finite(k.time, 0, 0, v.duration),
            x: finite(k.x, v.x, -200, 300),
            y: finite(k.y, v.y, -200, 300),
            scale: finite(k.scale, v.scale, 0.05, 10),
            rotation: finite(k.rotation, v.rotation, -3600, 3600),
            opacity: finite(k.opacity, v.opacity, 0, 1),
          }))
          .sort((a, b) => a.time - b.time)
      : [];
    const source = media.find((m) => m.id === v.mediaId);
    if (source && ["video", "audio"].includes(v.kind)) {
      v.inPoint = clamp(
        v.inPoint,
        0,
        Math.max(0, source.duration - MIN_CLIP * v.speed),
      );
      v.duration = clamp(
        v.duration,
        MIN_CLIP,
        Math.max(MIN_CLIP, (source.duration - v.inPoint) / v.speed),
      );
    }
    return v;
  });
  if (new Set(clips.map((c) => c.id)).size !== clips.length)
    throw new Error("Duplicate clip IDs");
  return {
    version: 1,
    id: str(raw.id, uid()),
    name: str(raw.name, "Untitled film"),
    updatedAt: Date.now(),
    media,
    tracks,
    clips,
    markers: Array.isArray(raw.markers)
      ? raw.markers.slice(0, 1000).map((m) => ({
          id: uid(),
          time: finite(m.time, 0, 0, 86400),
          label: str(m.label, "Marker"),
        }))
      : [],
    settings: {
      width: Math.round(finite(raw.settings.width, 1920, 240, 3840) / 2) * 2,
      height: Math.round(finite(raw.settings.height, 1080, 240, 3840) / 2) * 2,
      fps: finite(raw.settings.fps, 30, 1, 60),
      background: color(raw.settings.background, "#10141e"),
    },
  };
}

export function whiteboardStyle(id = "plain"): {
  base: string;
  accent: string;
  pattern: string;
} {
  const basics: Record<
    string,
    { base: string; accent: string; pattern: string }
  > = {
    plain: { base: "#fbfaf5", accent: "#7c8b9e", pattern: "plain" },
    warm: { base: "#f2e5cd", accent: "#80623e", pattern: "paper" },
    grid: { base: "#fbfaf5", accent: "#5b7482", pattern: "dots" },
    notebook: { base: "#fffdf7", accent: "#5d97bb", pattern: "lines" },
    chalkboard: { base: "#183b34", accent: "#ffffff", pattern: "chalk" },
  };
  if (basics[id]) return basics[id];
  const palettes = [
    ["#fffaf0", "#b99a68"],
    ["#ead9b8", "#876b43"],
    ["#f8e7e2", "#b16c6c"],
    ["#f4dce3", "#a85b75"],
    ["#ece7f7", "#76679b"],
    ["#e3daf2", "#70588d"],
    ["#e6f2fa", "#4e7f9d"],
    ["#dceef0", "#3c7479"],
    ["#e3f1e8", "#4f8063"],
    ["#dfe7d7", "#657558"],
    ["#fff6cf", "#9b812e"],
    ["#f9e1cf", "#a26745"],
    ["#ead6ca", "#865b49"],
    ["#e7e5df", "#6e6b63"],
    ["#dce2e7", "#566676"],
    ["#202637", "#b8c8ef"],
    ["#203d32", "#b9d6c7"],
    ["#3d283e", "#e3bddf"],
    ["#49372f", "#ead1bd"],
  ];
  const match = id.match(/^theme-(\d+)-(plain|paper|dots|lines|grid)$/);
  const colors = match ? palettes[Number(match[1])] : undefined;
  return match && colors
    ? { base: colors[0], accent: colors[1], pattern: match[2] }
    : basics["plain"];
}

/** Remove gaps without changing overlaps such as an existing cross dissolve. */
export function closeTrackGaps(clips: Clip[], trackId: string): Clip[] {
  const positions = new Map<string, number>();
  let cursor = 0,
    shift = 0;
  for (const clip of clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start)) {
    let start = clip.start - shift;
    if (start > cursor) {
      shift += start - cursor;
      start = cursor;
    }
    positions.set(clip.id, roundTime(start));
    cursor = Math.max(cursor, start + clip.duration);
  }
  return clips.map((c) =>
    positions.has(c.id) ? { ...c, start: positions.get(c.id)! } : c,
  );
}
/** Ripple following clips so adding a transition does not introduce a later gap. */
export function dissolveClips(clips: Clip[], id: string): Clip[] | undefined {
  const clip = clips.find((c) => c.id === id);
  if (!clip) return undefined;
  const next = clips
    .filter(
      (c) =>
        c.trackId === clip.trackId &&
        c.id !== id &&
        c.start >= clip.start + clip.duration - 0.001,
    )
    .sort((a, b) => a.start - b.start)[0];
  if (!next) return undefined;
  const overlap = Math.min(0.5, clip.duration / 2, next.duration / 2),
    shift = next.start - (clip.start + clip.duration - overlap);
  return clips.map((c) =>
    c.id === id
      ? { ...c, fadeOut: 0, audioFadeOut: overlap }
      : c.id === next.id
        ? {
            ...c,
            start: roundTime(c.start - shift),
            fadeIn: overlap,
            audioFadeIn: overlap,
          }
        : c.trackId === clip.trackId && c.start >= next.start
          ? { ...c, start: roundTime(c.start - shift) }
          : c,
  );
}
