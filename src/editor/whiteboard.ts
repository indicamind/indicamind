import {
  Clip,
  EditorProject,
  MIN_CLIP,
  clamp,
  roundTime,
  transformAt,
} from "./model";

export function boardAppearance(c: Clip) {
  return {
    whiteboardHand: c.whiteboardHand,
    whiteboardPattern: c.whiteboardPattern,
    whiteboardAccent: c.whiteboardAccent,
    whiteboardBackground: c.whiteboardBackground,
    whiteboardBackgroundMediaId: c.whiteboardBackgroundMediaId,
    transparentBoard: c.transparentBoard,
  };
}

// Invert the compositor's translate, rotate, scale and flips before recording ink.
export function boardPoint(
  c: Clip,
  time: number,
  u: number,
  v: number,
  aspect: number,
): [number, number] {
  const t = transformAt(c, time - c.start);
  const angle = (t.rotation * Math.PI) / 180;
  const x = (u - t.x / 100) * aspect;
  const y = v - t.y / 100;
  return [
    clamp(
      0.5 +
        (x * Math.cos(angle) + y * Math.sin(angle)) /
          (aspect * t.scale * (c.flipX ? -1 : 1)),
      0,
      1,
    ),
    clamp(
      0.5 +
        (y * Math.cos(angle) - x * Math.sin(angle)) /
          (t.scale * (c.flipY ? -1 : 1)),
      0,
      1,
    ),
  ];
}

// Preserve gaps, fixed footage and all other tracks. A split board keeps its
// source interval, so the animation still joins exactly after retiming.
export function fitBoardsToAudio(p: EditorProject, trackId: string): Clip[] {
  const lane = p.clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start);
  const end = Math.max(
    0,
    ...p.clips
      .filter((c) => c.kind === "audio")
      .map((c) => c.start + c.duration),
  );
  if (!end)
    throw new Error("Add narration or an audio clip to the timeline first.");
  if (
    lane.some(
      (c, i) => i && c.start < lane[i - 1].start + lane[i - 1].duration - 0.001,
    )
  )
    throw new Error(
      "Separate overlapping clips on this track before fitting to audio.",
    );
  const boards = lane.filter((c) => c.kind === "whiteboard");
  if (!boards.length) throw new Error("Select a track with whiteboard scenes.");
  const total = boards.reduce((sum, c) => sum + c.duration, 0);
  const last = lane[lane.length - 1];
  const ratio = (end - last.start - last.duration + total) / total;
  if (boards.some((c) => c.duration * ratio < MIN_CLIP + 0.001))
    throw new Error(
      "The audio ends too early to fit the scenes and other clips on this track.",
    );
  let offset = 0;
  const adjusted = new Map<string, Clip>();
  for (const clip of lane) {
    const next = { ...clip, start: roundTime(clip.start + offset) };
    if (clip.kind === "whiteboard") {
      next.duration = roundTime(clip.duration * ratio);
      offset += next.duration - clip.duration;
      next.inPoint *= ratio;
      next.revealDuration *= ratio;
      next.keyframes = clip.keyframes.map((k) => ({
        ...k,
        time: k.time * ratio,
      }));
    }
    adjusted.set(clip.id, next);
  }
  return p.clips.map((c) => adjusted.get(c.id) ?? c);
}
