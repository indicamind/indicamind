import { Compositor, FrameSource } from "./compositor";
import { EditorProject, isActive, projectDuration, sourceTime } from "./model";
import { MediaLibrary, liveSources, scheduleAudio, warmVideos } from "./media";
import type {
  Input as MediaInput,
  CanvasSink,
  WrappedCanvas,
} from "mediabunny";
export interface ExportOptions {
  format: "webm" | "mp4";
  mode: "auto" | "realtime";
  start: number;
  end: number;
  bitrate: number;
}
export interface ExportProgress {
  fraction: number;
  stage: string;
}
export async function renderVideo(
  project: EditorProject,
  library: MediaLibrary,
  compositor: Compositor,
  options: ExportOptions,
  signal: AbortSignal,
  progress: (p: ExportProgress) => void,
): Promise<Blob> {
  if (options.end <= options.start)
    throw new Error("The export range is empty.");
  progress({ fraction: 0, stage: "Preparing media" });
  await library.prepare(project);
  await compositor.ready();
  signal.throwIfAborted();
  if (options.mode === "auto" && typeof VideoEncoder !== "undefined") {
    try {
      return await offline(
        project,
        library,
        compositor,
        options,
        signal,
        progress,
      );
    } catch (error) {
      signal.throwIfAborted();
      // Only a codec capability failure may use compatibility capture. Decode/render failures remain visible.
      if (!(error instanceof EncoderUnavailable)) throw error;
      if (options.format === "mp4")
        throw new Error(
          "MP4 encoding is unavailable in this browser. Choose WebM or use Chrome / Edge.",
        );
      progress({ fraction: 0, stage: "Using compatibility export" });
    }
  } else if (options.format === "mp4")
    throw new Error(
      "MP4 export requires browser WebCodecs support. Choose WebM for compatibility export.",
    );
  // Compatibility capture owns separate video elements. Preview seek callbacks must
  // never move the video frames being recorded by an export.
  const exportLibrary = new MediaLibrary(() => undefined);
  try {
    await exportLibrary.prepare(project);
    return await realtime(
      project,
      exportLibrary,
      compositor,
      options,
      signal,
      progress,
      library,
    );
  } finally {
    exportLibrary.dispose();
  }
}
class EncoderUnavailable extends Error {}
async function mixedAudio(
  project: EditorProject,
  library: MediaLibrary,
  options: ExportOptions,
  signal: AbortSignal,
): Promise<AudioBuffer | undefined> {
  const duration = options.end - options.start;
  const audible = project.clips.some(
    (c) =>
      ["audio", "video"].includes(c.kind) &&
      !c.muted &&
      c.volume > 0 &&
      c.start < options.end &&
      c.start + c.duration > options.start &&
      project.media.some((m) => m.id === c.mediaId && m.hasAudio) &&
      project.tracks.some((t) => t.id === c.trackId && !t.muted),
  );
  if (!audible) return undefined;
  if (duration * 48000 * 2 * 4 > 768 * 1024 * 1024)
    throw new Error(
      "The audio mix exceeds browser memory limits. Export a shorter range.",
    );
  const context = new OfflineAudioContext(
    2,
    Math.ceil(duration * 48000),
    48000,
  );
  await scheduleAudio(
    project,
    library,
    context,
    context.destination,
    options.start,
    options.end,
    0,
    signal,
  );
  signal.throwIfAborted();
  return context.startRendering();
}
async function offline(
  project: EditorProject,
  library: MediaLibrary,
  compositor: Compositor,
  options: ExportOptions,
  signal: AbortSignal,
  progress: (p: ExportProgress) => void,
): Promise<Blob> {
  const {
    Input,
    BlobSource,
    ALL_FORMATS,
    CanvasSink,
    Output,
    BufferTarget,
    CanvasSource,
    AudioBufferSource,
    Mp4OutputFormat,
    WebMOutputFormat,
    getFirstEncodableVideoCodec,
    getFirstEncodableAudioCodec,
  } = await import("mediabunny");
  const format =
    options.format === "mp4" ? new Mp4OutputFormat() : new WebMOutputFormat();
  const codec = await getFirstEncodableVideoCodec(
    options.format === "mp4" ? ["avc"] : ["vp9", "vp8"],
    {
      width: project.settings.width,
      height: project.settings.height,
      bitrate: options.bitrate,
    },
  );
  if (!codec) throw new EncoderUnavailable("No compatible video encoder.");
  const audio = await mixedAudio(project, library, options, signal);
  signal.throwIfAborted();
  const audioCodec = audio
    ? await getFirstEncodableAudioCodec(
        options.format === "mp4" ? ["aac"] : ["opus"],
        { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 },
      )
    : null;
  if (audio && !audioCodec)
    throw new EncoderUnavailable("No compatible audio encoder.");
  const target = new BufferTarget();
  const output = new Output({ format, target });
  const canvas = document.createElement("canvas");
  canvas.width = project.settings.width;
  canvas.height = project.settings.height;
  const source = new CanvasSource(canvas, {
    codec,
    bitrate: options.bitrate,
    keyFrameInterval: 2,
  });
  output.addVideoTrack(source, { frameRate: project.settings.fps });
  const audioSource = audioCodec
    ? new AudioBufferSource({ codec: audioCodec, bitrate: 192000 })
    : undefined;
  if (audioSource) output.addAudioTrack(audioSource);
  const readers = new Map<
    string,
    {
      iterator: AsyncGenerator<WrappedCanvas | null, void, unknown>;
      current?: FrameSource;
    }
  >();
  const inputs: MediaInput[] = [];
  const fps = project.settings.fps;
  const count = Math.ceil((options.end - options.start) * fps);
  try {
    for (const clip of project.clips.filter(
      (c) =>
        c.kind === "video" &&
        c.start < options.end &&
        c.start + c.duration > options.start &&
        project.tracks.some((t) => t.id === c.trackId && !t.hidden),
    )) {
      signal.throwIfAborted();
      const asset = project.media.find((m) => m.id === clip.mediaId);
      if (!asset) throw new Error("Missing source media: " + clip.name);
      const input = new Input({
        source: new BlobSource(asset.blob),
        formats: ALL_FORMATS,
      });
      inputs.push(input);
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw new Error("Unreadable video: " + asset.name);
      const sink = new CanvasSink(track, { poolSize: 2 });
      function* timestamps() {
        for (let i = 0; i < count; i++) {
          const time = options.start + i / fps;
          if (isActive(clip, time))
            yield Math.min(asset!.duration - 0.0001, sourceTime(clip, time));
        }
      }
      readers.set(clip.id, {
        iterator: sink.canvasesAtTimestamps(timestamps()),
      });
    }
    await output.start();
    if (audioSource && audio) await audioSource.add(audio);
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const time = options.start + i / fps;
      for (const [id, reader] of readers) {
        const clip = project.clips.find((c) => c.id === id)!;
        if (!isActive(clip, time)) {
          reader.current = undefined;
          continue;
        }
        const frame = (await reader.iterator.next()).value;
        reader.current = frame
          ? {
              source: frame.canvas,
              width: frame.canvas.width,
              height: frame.canvas.height,
            }
          : undefined;
      }
      compositor.draw(project, time, canvas, (clip, asset) =>
        asset.kind === "video"
          ? readers.get(clip.id)?.current
          : liveSources(library, time, false)(clip, asset),
      );
      await source.add(i / fps, Math.min(1 / fps, options.end - time), {
        keyFrame: i % Math.max(1, Math.round(fps * 2)) === 0,
      });
      if (i % 4 === 0) {
        progress({ fraction: (i + 1) / count, stage: "Rendering frames" });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    signal.throwIfAborted();
    progress({ fraction: 0.99, stage: "Finalizing file" });
    await output.finalize();
    if (!target.buffer) throw new Error("The encoder produced no output.");
    return new Blob([target.buffer], { type: format.mimeType });
  } finally {
    for (const reader of readers.values())
      await reader.iterator.return().catch(() => undefined);
    for (const input of inputs) input.dispose();
    if (output.state !== "finalized" && output.state !== "canceled")
      await output.cancel().catch(() => undefined);
  }
}
async function realtime(
  project: EditorProject,
  library: MediaLibrary,
  compositor: Compositor,
  options: ExportOptions,
  signal: AbortSignal,
  progress: (p: ExportProgress) => void,
  audioLibrary: MediaLibrary,
): Promise<Blob> {
  if (
    typeof MediaRecorder === "undefined" ||
    !HTMLCanvasElement.prototype.captureStream
  )
    throw new Error(
      "This browser cannot export video. Use a browser with MediaRecorder or WebCodecs.",
    );
  await warmVideos(project, library);
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = project.settings.width;
  canvas.height = project.settings.height;
  compositor.draw(
    project,
    options.start,
    canvas,
    liveSources(library, options.start, false),
  );
  const stream = canvas.captureStream(project.settings.fps);
  let context: AudioContext | undefined;
  let recorder: MediaRecorder | undefined;
  let frame = 0;
  let sounds: Awaited<ReturnType<typeof scheduleAudio>> = [];
  try {
    const audio = await mixedAudio(project, audioLibrary, options, signal);
    if (audio) {
      context = new AudioContext();
      await context.suspend();
      const dest = context.createMediaStreamDestination();
      const src = context.createBufferSource();
      src.buffer = audio;
      src.connect(dest);
      src.start(context.currentTime);
      sounds.push({ source: src, gain: context.createGain() });
      for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
    }
    const type = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type)
      throw new Error(
        "WebM recording is unavailable. Use a browser with compatible video codecs.",
      );
    recorder = new MediaRecorder(stream, {
      mimeType: type,
      videoBitsPerSecond: options.bitrate,
    });
    const chunks: Blob[] = [];
    let fail: (error: unknown) => void = () => undefined;
    const failure = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const onAbort = () =>
      fail(new DOMException("Export cancelled", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    recorder.onerror = () => fail(new Error("Video recording failed."));
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const complete = new Promise<void>((resolve) => {
      recorder!.onstop = () => resolve();
    });
    try {
      recorder.start(250);
      await context?.resume();
      const start = performance.now();
      await Promise.race([
        failure,
        new Promise<void>((resolve, reject) => {
          const render = () => {
            try {
              signal.throwIfAborted();
              const elapsed = (performance.now() - start) / 1000;
              const time = Math.min(
                options.end - 0.000001,
                options.start + elapsed,
              );
              compositor.draw(
                project,
                time,
                canvas,
                liveSources(library, time, true),
              );
              progress({
                fraction: Math.min(1, elapsed / (options.end - options.start)),
                stage: "Recording in real time",
              });
              if (elapsed >= options.end - options.start) resolve();
              else frame = requestAnimationFrame(render);
            } catch (e) {
              reject(e);
            }
          };
          render();
        }),
      ]);
      recorder.stop();
      await Promise.race([complete, failure]);
      signal.throwIfAborted();
      return new Blob(chunks, { type });
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } finally {
    cancelAnimationFrame(frame);
    if (recorder && recorder.state !== "inactive") recorder.stop();
    for (const sound of sounds)
      try {
        sound.source.stop();
      } catch {}
    await context?.close();
    stream.getTracks().forEach((t) => t.stop());
    library.pauseVideos();
  }
}
