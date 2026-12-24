import {
  Clip,
  EditorProject,
  MediaAsset,
  clamp,
  isActive,
  sourceTime,
  uid,
} from "./model";

export class MediaLibrary {
  private urls = new Map<string, string>();
  private images = new Map<string, Promise<HTMLImageElement>>();
  private loadedImages = new Map<string, HTMLImageElement>();
  private videos = new Map<string, HTMLVideoElement>();
  private buffers = new Map<string, Promise<AudioBuffer | undefined>>();
  readonly thumbnails = new Map<string, string>();
  private disposed = false;
  constructor(private redraw: () => void) {}
  url(asset: MediaAsset): string {
    if (asset.thumbnail && !this.thumbnails.has(asset.id))
      this.thumbnails.set(asset.id, asset.thumbnail);
    let url = this.urls.get(asset.id);
    if (!url) {
      url = URL.createObjectURL(asset.blob);
      this.urls.set(asset.id, url);
    }
    return url;
  }
  async import(file: File): Promise<MediaAsset> {
    const ext = file.name.split(".").pop()?.toLowerCase();
    const kind = file.type.startsWith("image/")
      ? "image"
      : file.type.startsWith("audio/")
        ? "audio"
        : file.type.startsWith("video/")
          ? "video"
          : ["mp4", "webm", "mov", "m4v", "mkv"].includes(ext ?? "")
            ? "video"
            : ["mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(ext ?? "")
              ? "audio"
              : undefined;
    if (!kind) throw new Error("Unsupported file: " + file.name);
    const asset: MediaAsset = {
      id: uid(),
      name: file.name,
      kind,
      blob: file,
      duration: 5,
      width: 0,
      height: 0,
      hasAudio: kind === "audio",
    };
    if (kind === "image") {
      const image = await this.image(asset);
      asset.width = image.naturalWidth;
      asset.height = image.naturalHeight;
      this.thumbnails.set(asset.id, this.url(asset));
    } else {
      const { Input, BlobSource, ALL_FORMATS, CanvasSink } =
        await import("mediabunny");
      const input = new Input({
        source: new BlobSource(file),
        formats: ALL_FORMATS,
      });
      try {
        asset.duration = await input.computeDuration();
        if (!Number.isFinite(asset.duration) || asset.duration <= 0)
          throw new Error("Could not determine duration: " + file.name);
        const video = await input.getPrimaryVideoTrack();
        const audio = await input.getPrimaryAudioTrack();
        asset.hasAudio = !!audio;
        if (video) {
          asset.kind = "video";
          asset.width = await video.getDisplayWidth();
          asset.height = await video.getDisplayHeight();
          if (!(await video.canDecode()))
            throw new Error(
              "This browser cannot decode " +
                file.name +
                ". Try another file or browser.",
            );
          try {
            const sink = new CanvasSink(video, { width: 240, poolSize: 1 });
            const frame = await sink.getCanvas(
              Math.max(
                await video.getFirstTimestamp(),
                Math.min(0.1, asset.duration / 2),
              ),
            );
            if (frame) {
              const canvas = document.createElement("canvas");
              canvas.width = 240;
              canvas.height = Math.max(
                1,
                Math.round((240 * asset.height) / asset.width),
              );
              canvas
                .getContext("2d")!
                .drawImage(frame.canvas, 0, 0, canvas.width, canvas.height);
              this.thumbnails.set(
                asset.id,
                canvas.toDataURL("image/jpeg", 0.7),
              );
              asset.thumbnail = this.thumbnails.get(asset.id);
            }
          } catch {
            /* Thumbnails are optional; source media is preserved. */
          }
        } else if (!audio)
          throw new Error("No readable video or audio in " + file.name);
        else asset.kind = "audio";
      } finally {
        input.dispose();
      }
    }
    return asset;
  }
  async image(asset: MediaAsset): Promise<HTMLImageElement> {
    let promise = this.images.get(asset.id);
    if (!promise) {
      promise = new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
          if (!this.disposed) {
            this.loadedImages.set(asset.id, image);
            this.redraw();
          }
          resolve(image);
        };
        image.onerror = () => reject(new Error("Could not read " + asset.name));
        image.src = this.url(asset);
      });
      this.images.set(asset.id, promise);
    }
    return promise;
  }
  imageNow(asset: MediaAsset): HTMLImageElement | undefined {
    if (!this.images.has(asset.id))
      void this.image(asset).catch(() => undefined);
    return this.loadedImages.get(asset.id);
  }
  video(
    clip: Clip,
    asset: MediaAsset,
    time: number,
    playing: boolean,
  ): HTMLVideoElement {
    let video = this.videos.get(clip.id);
    if (!video) {
      video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = this.url(asset);
      video.onloadeddata = this.redraw;
      video.onseeked = this.redraw;
      this.videos.set(clip.id, video);
    }
    const target = clamp(
      sourceTime(clip, time),
      0,
      Math.max(0, asset.duration - 0.001),
    );
    if (
      Math.abs(video.currentTime - target) > (playing ? 0.15 : 0.008) &&
      !video.seeking
    )
      video.currentTime = target;
    video.playbackRate = clip.speed;
    if (playing && video.paused) void video.play().catch(() => undefined);
    if (!playing && !video.paused) video.pause();
    return video;
  }
  pauseVideos(except = new Set<string>()): void {
    for (const [id, video] of this.videos) if (!except.has(id)) video.pause();
  }
  async prepare(project: EditorProject): Promise<void> {
    const ids = new Set(
      project.clips
        .flatMap((c) => [
          c.mediaId,
          c.whiteboardBackgroundMediaId,
          ...(c.mediaIds ?? []),
        ])
        .filter((id): id is string => !!id),
    );
    await Promise.all(
      project.media
        .filter((m) => ids.has(m.id) && m.kind === "image")
        .map((m) => this.image(m)),
    );
  }
  async audio(asset: MediaAsset): Promise<AudioBuffer | undefined> {
    if (!asset.hasAudio) return undefined;
    let promise = this.buffers.get(asset.id);
    if (!promise) {
      promise = this.decodeAudio(asset).catch((error) => {
        this.buffers.delete(asset.id);
        throw error;
      });
      this.buffers.set(asset.id, promise);
    }
    return promise;
  }
  private async decodeAudio(
    asset: MediaAsset,
  ): Promise<AudioBuffer | undefined> {
    const { Input, BlobSource, ALL_FORMATS, AudioBufferSink } =
      await import("mediabunny");
    const input = new Input({
      source: new BlobSource(asset.blob),
      formats: ALL_FORMATS,
    });
    try {
      const track = await input.getPrimaryAudioTrack();
      if (!track) return undefined;
      if (await track.canDecode()) {
        const rate = await track.getSampleRate();
        const channels = Math.min(2, await track.getNumberOfChannels());
        const length = Math.ceil(asset.duration * rate);
        if (length * channels * 4 > 512 * 1024 * 1024)
          throw new Error(
            "Audio is too large to decode in browser memory. Trim the source first.",
          );
        const buffer = new AudioBuffer({
          length,
          sampleRate: rate,
          numberOfChannels: channels,
        });
        for await (const part of new AudioBufferSink(track).buffers()) {
          const offset = Math.round(part.timestamp * rate);
          const from = Math.max(0, -offset);
          const at = Math.max(0, offset);
          for (let c = 0; c < channels; c++) {
            const data = part.buffer.getChannelData(
              Math.min(c, part.buffer.numberOfChannels - 1),
            );
            if (at < buffer.length)
              buffer.copyToChannel(
                data.subarray(from, from + buffer.length - at),
                c,
                at,
              );
          }
        }
        return buffer;
      }
    } finally {
      input.dispose();
    }
    const context = new AudioContext();
    try {
      return await context.decodeAudioData(await asset.blob.arrayBuffer());
    } finally {
      await context.close();
    }
  }
  async waveform(asset: MediaAsset): Promise<number[]> {
    const buffer = await this.audio(asset);
    if (!buffer) return [];
    const samples = buffer.getChannelData(0);
    const step = Math.max(1, Math.floor(samples.length / 120));
    const peaks: number[] = [];
    for (let i = 0; i < 120; i++) {
      let peak = 0;
      const end = Math.min(samples.length, (i + 1) * step);
      for (let j = i * step; j < end; j += Math.max(1, Math.floor(step / 500)))
        peak = Math.max(peak, Math.abs(samples[j]));
      peaks.push(peak);
    }
    const max = Math.max(0.001, ...peaks);
    return peaks.map((p) => p / max);
  }
  dispose(): void {
    this.disposed = true;
    for (const video of this.videos.values()) {
      video.pause();
      video.onloadeddata = null;
      video.onseeked = null;
      video.removeAttribute("src");
      video.load();
    }
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.images.clear();
    this.loadedImages.clear();
    this.videos.clear();
    this.buffers.clear();
    this.thumbnails.clear();
  }
}
export interface ScheduledSound {
  source: AudioBufferSourceNode;
  gain: GainNode;
}
export async function scheduleAudio(
  project: EditorProject,
  library: MediaLibrary,
  context: BaseAudioContext,
  destination: AudioNode,
  from: number,
  until: number,
  origin: number,
  signal?: AbortSignal,
): Promise<ScheduledSound[]> {
  const sounds: ScheduledSound[] = [];
  try {
    for (const clip of project.clips) {
      signal?.throwIfAborted();
      const track = project.tracks.find((t) => t.id === clip.trackId);
      if (
        !track ||
        track.muted ||
        clip.muted ||
        clip.volume === 0 ||
        !["audio", "video"].includes(clip.kind) ||
        clip.start + clip.duration <= from ||
        clip.start >= until
      )
        continue;
      const asset = project.media.find((m) => m.id === clip.mediaId);
      if (!asset?.hasAudio) continue;
      const buffer = await library.audio(asset);
      signal?.throwIfAborted();
      if (!buffer) continue;
      const start = Math.max(from, clip.start);
      const end = Math.min(until, clip.start + clip.duration);
      const local = start - clip.start;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = clip.speed;
      const gain = context.createGain();
      const panner = context.createStereoPanner();
      panner.pan.value = clip.pan;
      source.connect(gain).connect(panner).connect(destination);
      const at = origin + start - from;
      const audioEnd = at + end - start;
      // Insert envelope corner points so fades and a resumed playhead use the same gain curve.
      const points = new Set([
        local,
        end - clip.start,
        clip.audioFadeIn,
        clip.duration - clip.audioFadeOut,
        ...(clip.audioFadeIn + clip.audioFadeOut > clip.duration
          ? [
              (clip.duration * clip.audioFadeIn) /
                (clip.audioFadeIn + clip.audioFadeOut),
            ]
          : []),
      ]);
      for (const point of [...points]
        .filter((t) => t >= local && t <= end - clip.start)
        .sort((a, b) => a - b)) {
        const value =
          clip.volume *
          Math.min(
            clip.audioFadeIn ? clamp(point / clip.audioFadeIn, 0, 1) : 1,
            clip.audioFadeOut
              ? clamp((clip.duration - point) / clip.audioFadeOut, 0, 1)
              : 1,
          );
        const when = at + point - local;
        if (point === local) gain.gain.setValueAtTime(value, when);
        else gain.gain.linearRampToValueAtTime(value, when);
      }
      const offset = clip.inPoint + local * clip.speed;
      const sourceLength = Math.min(
        (end - start) * clip.speed,
        buffer.duration - offset,
      );
      if (sourceLength <= 0) {
        source.disconnect();
        continue;
      }
      source.start(at, Math.max(0, offset), sourceLength);
      source.stop(audioEnd + 0.01);
      sounds.push({ source, gain });
    }
    return sounds;
  } catch (error) {
    for (const sound of sounds)
      try {
        sound.source.stop();
      } catch {}
    throw error;
  }
}

export function liveSources(
  library: MediaLibrary,
  time: number,
  playing: boolean,
): import("./compositor").SourceProvider {
  return (clip, asset) => {
    if (asset.kind === "image") {
      const image = library.imageNow(asset);
      return image
        ? {
            source: image,
            width: image.naturalWidth,
            height: image.naturalHeight,
          }
        : undefined;
    }
    if (asset.kind === "video") {
      const video = library.video(clip, asset, time, playing);
      return video.readyState >= 2
        ? { source: video, width: video.videoWidth, height: video.videoHeight }
        : undefined;
    }
    return undefined;
  };
}
export async function warmVideos(
  project: EditorProject,
  library: MediaLibrary,
): Promise<void> {
  await Promise.all(
    project.clips
      .filter((c) => c.kind === "video")
      .map(async (clip) => {
        const asset = project.media.find((m) => m.id === clip.mediaId);
        if (!asset) throw new Error("Missing media for " + clip.name);
        const video = library.video(clip, asset, clip.start, false);
        if (video.readyState >= 2 && !video.seeking) return;
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            if (video.readyState >= 2 && !video.seeking) {
              cleanup();
              resolve();
            }
          };
          const fail = () => {
            cleanup();
            reject(new Error("Could not prepare " + asset.name));
          };
          const timeout = setTimeout(fail, 15000);
          const cleanup = () => {
            clearTimeout(timeout);
            video.removeEventListener("loadeddata", done);
            video.removeEventListener("seeked", done);
            video.removeEventListener("error", fail);
          };
          video.addEventListener("loadeddata", done);
          video.addEventListener("seeked", done);
          video.addEventListener("error", fail);
          done();
        });
      }),
  );
}
