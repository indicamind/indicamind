import {
  AfterViewInit,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  ViewChild,
  computed,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import type {
  AudioBufferSource as MediaAudioBufferSource,
  Input as MediaInput,
  VideoSample,
} from "mediabunny";
import {
  ProjectStore,
  SavedAsset,
  SavedAudioTrack,
  SavedProject,
  SavedScene,
} from "./project-store";

interface Asset extends SavedAsset {
  url: string;
}

interface Scene extends Omit<SavedScene, "assets" | "blob"> {
  kind: "whiteboard" | "video";
  assets: Asset[];
  videoUrl?: string;
}

interface AudioTrack extends SavedAudioTrack {
  url: string;
}

@Component({
  selector: "app-whiteboard",
  imports: [FormsModule, RouterLink],
  templateUrl: "./app.html",
  styleUrl: "./app.css",
})
export class WhiteboardComponent implements AfterViewInit, OnDestroy {
  @ViewChild("canvas") private canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild("audio") private audioRef!: ElementRef<HTMLAudioElement>;
  @ViewChild("video") private videoRef!: ElementRef<HTMLVideoElement>;
  @ViewChild("cutterVideo")
  private cutterVideoRef?: ElementRef<HTMLVideoElement>;

  readonly activeTab = signal<"studio" | "cutter">("studio");
  readonly cutterFile = signal<File | null>(null);
  readonly cutterUrl = signal("");
  readonly cutterDuration = signal(0);
  readonly cutterStart = signal(0);
  readonly cutterEnd = signal(0);
  readonly cutterPlayhead = signal(0);
  readonly isCutting = signal(false);
  readonly cutterProgress = signal(0);

  readonly scenes = signal<Scene[]>([]);
  readonly selectedIndex = signal(0);
  readonly currentTime = signal(0);
  readonly isPlaying = signal(false);
  readonly isExporting = signal(false);
  readonly isRecording = signal(false);
  readonly recordingSeconds = signal(0);
  readonly isScreenRecording = signal(false);
  readonly screenRecordingSeconds = signal(0);
  readonly backgroundId = signal("plain");
  readonly customBackgroundName = signal("");
  readonly backgroundTemplates = this.buildBackgroundTemplates();
  readonly projectName = signal("My whiteboard story");
  readonly currentProjectId = signal("local-project");
  readonly projects = signal<{ id: string; name: string; updatedAt: number }[]>(
    [],
  );
  readonly audioTracks = signal<AudioTrack[]>([]);
  readonly audioDuration = computed(() =>
    this.audioTracks().reduce((total, track) => total + track.duration, 0),
  );
  readonly status = signal("Saved locally");
  readonly message = signal("");
  readonly duration = computed(() =>
    Math.max(
      1,
      this.scenes().reduce((total, scene) => total + scene.duration, 0),
      this.audioDuration(),
    ),
  );

  private activeAudioTrackId?: string;
  private activeVideoSceneId?: string;
  private customBackgroundBlob?: Blob;
  private customBackgroundUrl?: string;
  private readonly customBackgroundImage = new Image();
  private microphoneRecorder?: MediaRecorder;
  private microphoneStream?: MediaStream;
  private recordingTimer?: ReturnType<typeof setInterval>;
  private recordingStartedAt = 0;
  private screenRecorder?: MediaRecorder;
  private screenCaptureStream?: MediaStream;
  private screenMicrophoneStream?: MediaStream;
  private screenAudioContext?: AudioContext;
  private screenRecordingTimer?: ReturnType<typeof setInterval>;
  private screenRecordingStartedAt = 0;
  private frame = 0;
  private startedAt = 0;
  private pausedAt = 0;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saveChain: Promise<void> = Promise.resolve();
  private destroyed = false;
  private hasUnsavedChanges = false;
  readonly isReady = signal(false);
  private captureRequestPending = false;
  private readonly store = new ProjectStore();
  private readonly sketchCache = new Map<string, HTMLCanvasElement>();
  private readonly pendingSketches = new Set<string>();
  private readonly handImage = new Image();

  constructor() {
    this.handImage.src = "assets/whiteboard/hand-pencil-v2.png";
    this.handImage.onload = () => this.draw(this.currentTime());
  }

  setBackground(id: string): void {
    this.backgroundId.set(id);
    this.queueSave();
    this.draw(this.currentTime());
  }

  uploadBackground(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || !file.type.startsWith("image/")) return;
    if (this.customBackgroundUrl) URL.revokeObjectURL(this.customBackgroundUrl);
    this.customBackgroundBlob = file;
    this.customBackgroundUrl = URL.createObjectURL(file);
    this.customBackgroundName.set(file.name);
    this.customBackgroundImage.src = this.customBackgroundUrl;
    this.customBackgroundImage.onload = () => this.draw(this.currentTime());
    this.backgroundId.set("custom");
    input.value = "";
    this.queueSave();
    this.message.set("Custom canvas background added");
  }

  async ngAfterViewInit(): Promise<void> {
    try {
      await this.restore();
    } catch {
      this.status.set("Storage unavailable");
      this.message.set(
        "Browser storage is unavailable. Allow site storage to save projects.",
      );
    }
    this.isReady.set(true);
    this.draw(0);
  }

  async canLeave(): Promise<boolean> {
    if (
      this.captureRequestPending ||
      this.isExporting() ||
      this.isCutting() ||
      this.isRecording() ||
      this.isScreenRecording()
    ) {
      this.message.set(
        "Stop recording or wait for the export to finish before leaving the studio.",
      );
      return false;
    }
    if (!this.isReady()) return false;
    await this.saveChain;
    return !this.hasUnsavedChanges || this.save();
  }

  @HostListener("window:pagehide")
  flushPendingSave(): void {
    if (this.isReady() && this.saveTimer) void this.save();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.saveTimer);
    cancelAnimationFrame(this.frame);
    clearInterval(this.recordingTimer);
    clearInterval(this.screenRecordingTimer);
    this.microphoneStream?.getTracks().forEach((track) => track.stop());
    this.screenCaptureStream?.getTracks().forEach((track) => track.stop());
    this.screenMicrophoneStream?.getTracks().forEach((track) => track.stop());
    void this.screenAudioContext?.close();
    this.audioRef?.nativeElement.pause();
    this.videoRef?.nativeElement.pause();
    this.cutterVideoRef?.nativeElement.pause();
    this.revokeUrls();
    if (this.cutterUrl()) URL.revokeObjectURL(this.cutterUrl());
  }

  openTab(tab: "studio" | "cutter"): void {
    if (tab === "cutter") this.pause();
    else this.cutterVideoRef?.nativeElement.pause();
    this.activeTab.set(tab);
    if (tab === "studio") this.draw(this.currentTime());
  }

  loadCutterVideo(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || !file.type.startsWith("video/")) return;
    if (this.cutterUrl()) URL.revokeObjectURL(this.cutterUrl());
    this.cutterFile.set(file);
    this.cutterUrl.set(URL.createObjectURL(file));
    this.cutterDuration.set(0);
    this.cutterStart.set(0);
    this.cutterEnd.set(0);
    this.cutterPlayhead.set(0);
    this.cutterProgress.set(0);
    input.value = "";
  }

  async cutterMetadataLoaded(): Promise<void> {
    let duration = this.cutterVideoRef?.nativeElement.duration || 0;
    if (!Number.isFinite(duration)) {
      const file = this.cutterFile();
      if (!file) return;
      try {
        duration = await this.mediaDuration(file);
      } catch {
        this.message.set(
          "Could not read this video. Choose a supported video file.",
        );
        return;
      }
      if (file !== this.cutterFile()) return;
    }
    this.cutterDuration.set(duration);
    this.cutterEnd.set(duration);
  }

  updateCutterStart(value: number | string): void {
    const start = Math.max(
      0,
      Math.min(
        Number(value) || 0,
        this.cutterEnd() - Math.min(0.1, this.cutterDuration()),
      ),
    );
    this.cutterStart.set(start);
    this.seekCutter(start);
  }

  updateCutterEnd(value: number | string): void {
    const end = Math.min(
      this.cutterDuration(),
      Math.max(Number(value) || 0, this.cutterStart() + 0.1),
    );
    this.cutterEnd.set(end);
    this.seekCutter(end);
  }

  seekCutter(value: number | string): void {
    const time = Math.max(
      0,
      Math.min(this.cutterDuration(), Number(value) || 0),
    );
    this.cutterPlayhead.set(time);
    if (this.cutterVideoRef)
      this.cutterVideoRef.nativeElement.currentTime = time;
  }

  cutterTimeUpdated(): void {
    const video = this.cutterVideoRef?.nativeElement;
    if (!video) return;
    if (!video.paused && video.currentTime >= this.cutterEnd()) {
      video.pause();
      video.currentTime = this.cutterStart();
    }
    this.cutterPlayhead.set(video.currentTime);
  }

  previewCut(): void {
    const video = this.cutterVideoRef?.nativeElement;
    if (!video) return;
    video.currentTime = this.cutterStart();
    void video
      .play()
      .catch(() =>
        this.message.set(
          "Could not play this video. Choose a supported video file.",
        ),
      );
  }

  async exportCut(addToProject = false): Promise<void> {
    const file = this.cutterFile();
    if (!file || this.isCutting() || this.cutterEnd() <= this.cutterStart())
      return;
    this.isCutting.set(true);
    this.cutterProgress.set(0);
    let input: MediaInput | undefined;
    try {
      const {
        ALL_FORMATS,
        BlobSource,
        BufferTarget,
        Conversion,
        Input,
        Output,
        WebMOutputFormat,
      } = await import("mediabunny");
      input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      const target = new BufferTarget();
      const output = new Output({ format: new WebMOutputFormat(), target });
      const conversion = await Conversion.init({
        input,
        output,
        tracks: "primary",
        trim: { start: this.cutterStart(), end: this.cutterEnd() },
      });
      if (!conversion.isValid)
        throw new Error("This video format cannot be cut in this browser");
      conversion.onProgress = (progress) => this.cutterProgress.set(progress);
      await conversion.execute();
      if (!target.buffer) throw new Error("No cut video was produced");
      const blob = new Blob([target.buffer], { type: "video/webm" });
      const base = file.name.replace(/\.[^.]+$/, "") || "video";
      const name = `${base}-cut.webm`;
      if (addToProject) {
        this.insertVideoClips([{ blob, name }]);
        this.activeTab.set("studio");
        this.message.set("Cut video added to the project timeline");
      } else {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        this.message.set("Cut video downloaded");
      }
    } catch (error) {
      console.error(error);
      this.message.set(
        error instanceof Error ? error.message : "Could not cut this video",
      );
    } finally {
      input?.dispose();
      this.isCutting.set(false);
    }
  }

  async addImages(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length) return;

    const additions: Scene[] = files.map((blob) => ({
      id: crypto.randomUUID(),
      name: blob.name,
      duration: 4,
      kind: "whiteboard",
      assets: [
        {
          id: crypto.randomUUID(),
          name: blob.name,
          blob,
          url: URL.createObjectURL(blob),
        },
      ],
    }));
    this.scenes.update((items) => [...items, ...additions]);
    this.selectedIndex.set(this.scenes().length - additions.length);
    input.value = "";
    this.queueSave();
    this.seek(this.sceneStart(this.selectedIndex()));
    this.message.set(
      `${additions.length} ${additions.length === 1 ? "scene" : "scenes"} added`,
    );
  }

  addVideos(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []).filter((file) =>
      file.type.startsWith("video/"),
    );
    if (!files.length) return;
    this.insertVideoClips(files.map((blob) => ({ blob, name: blob.name })));
    input.value = "";
    this.message.set(
      `${files.length} video ${files.length === 1 ? "clip" : "clips"} added`,
    );
  }

  async startScreencast(): Promise<void> {
    if (this.isScreenRecording() || this.captureRequestPending) return;
    if (
      !navigator.mediaDevices?.getDisplayMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      this.message.set("Screen recording is not supported in this browser");
      return;
    }
    this.pause();
    this.captureRequestPending = true;
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: true,
      });
      this.screenCaptureStream = displayStream;
      let microphoneStream: MediaStream;
      try {
        microphoneStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        this.screenMicrophoneStream = microphoneStream;
      } catch {
        displayStream.getTracks().forEach((track) => track.stop());
        this.message.set(
          "Microphone permission is required to record your voice",
        );
        return;
      }

      const context = new AudioContext();
      this.screenAudioContext = context;
      const destination = context.createMediaStreamDestination();
      const connectAudio = (stream: MediaStream) => {
        if (!stream.getAudioTracks().length) return;
        context.createMediaStreamSource(stream).connect(destination);
      };
      connectAudio(displayStream);
      connectAudio(microphoneStream);

      const combinedStream = new MediaStream([
        ...displayStream.getVideoTracks(),
        ...destination.stream.getAudioTracks(),
      ]);
      const preferredTypes = [
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ];
      const mimeType = preferredTypes.find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      const recorder = new MediaRecorder(
        combinedStream,
        mimeType ? { mimeType } : undefined,
      );
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        clearInterval(this.screenRecordingTimer);
        this.screenRecordingTimer = undefined;
        this.isScreenRecording.set(false);
        const type = recorder.mimeType || chunks[0]?.type || "video/webm";
        const blob = new Blob(chunks, { type });
        this.releaseScreencastResources();
        if (blob.size) {
          this.insertVideoClips([
            {
              blob,
              name: `Screencast ${new Date().toLocaleString().replaceAll("/", "-")}.webm`,
            },
          ]);
          this.message.set("Screencast added to the timeline");
        }
      };
      recorder.onerror = () => {
        this.message.set("Screen recording failed");
        this.stopScreencast();
      };
      displayStream.getVideoTracks()[0].onended = () => this.stopScreencast();
      this.screenCaptureStream = displayStream;
      this.screenMicrophoneStream = microphoneStream;
      this.screenAudioContext = context;
      this.screenRecorder = recorder;
      this.screenRecordingSeconds.set(0);
      this.screenRecordingStartedAt = performance.now();
      this.isScreenRecording.set(true);
      recorder.start(500);
      this.screenRecordingTimer = setInterval(() => {
        this.screenRecordingSeconds.set(
          (performance.now() - this.screenRecordingStartedAt) / 1000,
        );
      }, 200);
    } catch (error) {
      const denied =
        error instanceof DOMException && error.name === "NotAllowedError";
      this.message.set(
        denied
          ? "Screen sharing was cancelled"
          : "Could not start screen recording",
      );
      this.releaseScreencastResources();
    } finally {
      this.captureRequestPending = false;
    }
  }

  stopScreencast(): void {
    if (!this.screenRecorder || this.screenRecorder.state === "inactive")
      return;
    this.screenRecorder.stop();
  }

  private insertVideoClips(clips: { blob: Blob; name: string }[]): void {
    const additions: Scene[] = clips.map(({ blob: videoBlob, name }) => ({
      id: crypto.randomUUID(),
      name,
      duration: 1,
      kind: "video",
      assets: [],
      videoBlob,
      videoUrl: URL.createObjectURL(videoBlob),
    }));
    const insertionIndex = this.scenes().length ? this.selectedIndex() + 1 : 0;
    this.scenes.update((items) => [
      ...items.slice(0, insertionIndex),
      ...additions,
      ...items.slice(insertionIndex),
    ]);
    this.selectedIndex.set(insertionIndex);
    additions.forEach((scene) => this.readVideoDuration(scene));
    this.queueSave();
    this.seek(this.sceneStart(insertionIndex));
  }

  private releaseScreencastResources(): void {
    this.screenCaptureStream?.getTracks().forEach((track) => track.stop());
    this.screenMicrophoneStream?.getTracks().forEach((track) => track.stop());
    void this.screenAudioContext?.close();
    this.screenCaptureStream = undefined;
    this.screenMicrophoneStream = undefined;
    this.screenAudioContext = undefined;
    this.screenRecorder = undefined;
  }

  addImagesToPage(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []).filter((file) =>
      file.type.startsWith("image/"),
    );
    const selected = this.scenes()[this.selectedIndex()];
    if (!files.length || !selected || selected.kind !== "whiteboard") return;
    const assets: Asset[] = files.map((blob) => ({
      id: crypto.randomUUID(),
      name: blob.name,
      blob,
      url: URL.createObjectURL(blob),
    }));
    this.scenes.update((items) =>
      items.map((scene, index) =>
        index === this.selectedIndex()
          ? {
              ...scene,
              name:
                scene.assets.length === 1
                  ? `${scene.name} + ${files.length}`
                  : scene.name,
              assets: [...scene.assets, ...assets],
            }
          : scene,
      ),
    );
    input.value = "";
    this.queueSave();
    this.draw(this.currentTime());
    this.message.set(
      `${files.length} ${files.length === 1 ? "image" : "images"} added to this page`,
    );
  }

  async addAudio(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []).filter((file) =>
      file.type.startsWith("audio/"),
    );
    if (!files.length) return;
    files.forEach((file) => this.addAudioTrack(file, file.name));
    input.value = "";
    this.message.set(
      `${files.length} audio ${files.length === 1 ? "clip" : "clips"} added`,
    );
  }

  async startRecording(): Promise<void> {
    if (this.isRecording() || this.captureRequestPending) return;
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      this.message.set("Audio recording is not supported in this browser");
      return;
    }

    this.pause();
    this.captureRequestPending = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      this.microphoneStream = stream;
      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/mp4;codecs=mp4a.40.2",
        "audio/webm",
        "audio/mp4",
      ];
      const mimeType = preferredTypes.find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      const recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType } : undefined,
      );
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        this.isRecording.set(false);
        clearInterval(this.recordingTimer);
        const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
        const extension = type.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(chunks, { type });
        stream.getTracks().forEach((track) => track.stop());
        this.microphoneStream = undefined;
        this.microphoneRecorder = undefined;
        if (blob.size) {
          this.addAudioTrack(
            blob,
            `Recorded narration ${this.audioTracks().length + 1}.${extension}`,
          );
          this.message.set("Recording saved as narration");
        }
      };
      recorder.onerror = () => {
        this.message.set("The microphone recording failed");
        this.stopRecording();
      };
      this.microphoneStream = stream;
      this.microphoneRecorder = recorder;
      this.recordingSeconds.set(0);
      this.recordingStartedAt = performance.now();
      this.isRecording.set(true);
      recorder.start(250);
      this.recordingTimer = setInterval(() => {
        this.recordingSeconds.set(
          (performance.now() - this.recordingStartedAt) / 1000,
        );
      }, 200);
    } catch (error) {
      const denied =
        error instanceof DOMException && error.name === "NotAllowedError";
      this.message.set(
        denied
          ? "Microphone permission was not granted"
          : "Could not access the microphone",
      );
      this.microphoneStream?.getTracks().forEach((track) => track.stop());
      this.microphoneStream = undefined;
      this.isRecording.set(false);
      clearInterval(this.recordingTimer);
    } finally {
      this.captureRequestPending = false;
    }
  }

  stopRecording(): void {
    if (
      !this.microphoneRecorder ||
      this.microphoneRecorder.state === "inactive"
    )
      return;
    clearInterval(this.recordingTimer);
    this.recordingTimer = undefined;
    this.microphoneRecorder.stop();
  }

  selectScene(index: number): void {
    this.selectedIndex.set(index);
    this.seek(this.sceneStart(index));
  }

  updateDuration(value: number): void {
    const duration = Math.max(1, Math.min(30, Number(value) || 1));
    this.scenes.update((items) =>
      items.map((scene, index) =>
        index === this.selectedIndex() ? { ...scene, duration } : scene,
      ),
    );
    this.queueSave();
    this.draw(this.currentTime());
  }

  updateSceneDuration(id: string, value: number): void {
    const duration = Math.max(1, Math.min(300, Number(value) || 1));
    this.scenes.update((items) =>
      items.map((scene) =>
        scene.id === id && scene.kind === "whiteboard"
          ? { ...scene, duration }
          : scene,
      ),
    );
    this.queueSave();
    this.draw(this.currentTime());
  }

  adjustSceneDuration(id: string, delta: number): void {
    const scene = this.scenes().find((item) => item.id === id);
    if (!scene || scene.kind !== "whiteboard") return;
    this.updateSceneDuration(id, Number((scene.duration + delta).toFixed(1)));
  }

  removeSelected(): void {
    const index = this.selectedIndex();
    const scene = this.scenes()[index];
    if (!scene) return;
    if (scene.videoUrl) URL.revokeObjectURL(scene.videoUrl);
    scene.assets.forEach((asset) => {
      URL.revokeObjectURL(asset.url);
      this.sketchCache.delete(asset.id);
    });
    this.scenes.update((items) =>
      items.filter((_, itemIndex) => itemIndex !== index),
    );
    this.selectedIndex.set(
      Math.max(0, Math.min(index, this.scenes().length - 1)),
    );
    this.seek(0);
    this.queueSave();
  }

  fitScenesToAudio(): void {
    const audioDuration = this.audioDuration();
    const scenes = this.scenes();
    if (!audioDuration || !scenes.length) return;
    const fixedVideoDuration = scenes
      .filter((scene) => scene.kind === "video")
      .reduce((sum, scene) => sum + scene.duration, 0);
    const whiteboardScenes = scenes.filter(
      (scene) => scene.kind === "whiteboard",
    );
    const whiteboardDuration = whiteboardScenes.reduce(
      (sum, scene) => sum + scene.duration,
      0,
    );
    const availableDuration = Math.max(
      whiteboardScenes.length,
      audioDuration - fixedVideoDuration,
    );
    this.scenes.set(
      scenes.map((scene) => ({
        ...scene,
        duration:
          scene.kind === "video"
            ? scene.duration
            : Math.max(
                1,
                Number(
                  (
                    (scene.duration / Math.max(1, whiteboardDuration)) *
                    availableDuration
                  ).toFixed(2),
                ),
              ),
      })),
    );
    this.seek(0);
    this.queueSave();
    this.message.set("Scene timing fitted to narration");
  }

  renameAudioTrack(id: string, name: string): void {
    this.audioTracks.update((tracks) =>
      tracks.map((track) =>
        track.id === id ? { ...track, name: name.trimStart() } : track,
      ),
    );
    this.queueSave();
  }

  removeAudioTrack(id: string): void {
    const track = this.audioTracks().find((item) => item.id === id);
    if (!track) return;
    this.audioRef.nativeElement.pause();
    URL.revokeObjectURL(track.url);
    this.audioTracks.update((tracks) =>
      tracks.filter((item) => item.id !== id),
    );
    this.activeAudioTrackId = undefined;
    this.syncAudioAt(this.currentTime(), this.isPlaying());
    this.queueSave();
    this.message.set("Audio clip removed");
  }

  async newProject(): Promise<void> {
    if (!this.canChangeProject() || !(await this.save())) return;
    this.clearRuntimeProject();
    const id = crypto.randomUUID();
    this.currentProjectId.set(id);
    this.projectName.set(`Untitled project ${this.projects().length + 1}`);
    localStorage.setItem("scribble-studio-current-project", id);
    await this.save();
    this.status.set("New project");
    this.message.set("New project created");
    this.draw(0);
  }

  async switchProject(id: string): Promise<void> {
    if (!id || id === this.currentProjectId()) return;
    if (!this.canChangeProject() || !(await this.save())) return;
    await this.loadProject(id);
    this.message.set("Project opened");
  }

  async deleteCurrentProject(): Promise<void> {
    if (!this.canChangeProject()) return;
    if (!confirm(`Delete “${this.projectName()}” and all of its local media?`))
      return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    await this.saveChain;
    const deletedId = this.currentProjectId();
    try {
      await this.store.delete(deletedId);
    } catch {
      this.message.set(
        "Could not delete this project. Check browser storage and try again.",
      );
      return;
    }
    const remaining = (await this.store.list()).filter(
      (project) => project.id !== deletedId,
    );
    this.projects.set(
      remaining.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
    );
    if (remaining.length) {
      await this.loadProject(remaining[0].id);
    } else {
      this.clearRuntimeProject();
      const id = crypto.randomUUID();
      this.currentProjectId.set(id);
      this.projectName.set("Untitled project 1");
      localStorage.setItem("scribble-studio-current-project", id);
      await this.save();
    }
    this.message.set("Project deleted");
    this.draw(0);
  }

  private canChangeProject(): boolean {
    if (
      !this.isReady() ||
      this.captureRequestPending ||
      this.isExporting() ||
      this.isCutting() ||
      this.isRecording() ||
      this.isScreenRecording()
    ) {
      this.message.set(
        "Stop recording or wait for the export to finish before changing projects.",
      );
      return false;
    }
    return true;
  }

  moveSelected(direction: -1 | 1): void {
    const from = this.selectedIndex();
    const to = from + direction;
    if (to < 0 || to >= this.scenes().length) return;
    this.scenes.update((items) => {
      const copy = [...items];
      [copy[from], copy[to]] = [copy[to], copy[from]];
      return copy;
    });
    this.selectedIndex.set(to);
    this.seek(this.sceneStart(to));
    this.queueSave();
  }

  togglePlayback(): void {
    if (!this.scenes().length) return;
    if (this.isPlaying()) {
      this.pause();
      return;
    }
    if (this.currentTime() >= this.duration()) this.seek(0);
    this.isPlaying.set(true);
    this.startedAt = performance.now() - this.currentTime() * 1000;
    this.syncAudioAt(this.currentTime(), true);
    this.tick();
  }

  pause(): void {
    this.isPlaying.set(false);
    this.pausedAt = this.currentTime();
    this.audioRef?.nativeElement.pause();
    this.videoRef?.nativeElement.pause();
    cancelAnimationFrame(this.frame);
  }

  seek(value: number | string): void {
    const time = Math.max(0, Math.min(this.duration(), Number(value) || 0));
    this.currentTime.set(time);
    this.pausedAt = time;
    this.syncAudioAt(time, this.isPlaying());
    if (this.isPlaying()) this.startedAt = performance.now() - time * 1000;
    this.draw(time);
  }

  setProjectName(value: string): void {
    this.projectName.set(value.trimStart());
    this.queueSave();
  }

  async exportVideo(): Promise<void> {
    if (!this.scenes().length || this.isExporting() || this.isCutting()) return;
    this.isExporting.set(true);
    try {
      if (typeof VideoEncoder !== "undefined") {
        try {
          await this.exportVideoOffline();
          return;
        } catch (error) {
          console.warn(
            "Offline export unavailable; falling back to MediaRecorder.",
            error,
          );
          this.message.set(
            "Fast export is unavailable in this browser; using compatibility mode",
          );
        }
      }
      await this.exportVideoRealtime();
    } catch (error) {
      this.status.set("Export failed");
      this.message.set(
        error instanceof Error
          ? error.message
          : "Could not export this project",
      );
    } finally {
      this.isExporting.set(false);
    }
  }

  private async exportVideoOffline(): Promise<void> {
    const {
      ALL_FORMATS,
      AudioBufferSource: MediaAudioBufferSourceClass,
      BlobSource,
      BufferTarget,
      CanvasSource,
      getFirstEncodableVideoCodec,
      Input,
      Output,
      VideoSampleSink,
      WebMOutputFormat,
    } = await import("mediabunny");
    this.pause();
    this.isExporting.set(true);
    this.status.set("Preparing fast export…");
    await this.prepareSceneAssetsForExport();

    const canvas = document.createElement("canvas");
    canvas.width = 1920;
    canvas.height = 1080;
    const target = new BufferTarget();
    const output = new Output({ format: new WebMOutputFormat(), target });
    const codec = await getFirstEncodableVideoCodec(["vp9", "vp8"], {
      width: canvas.width,
      height: canvas.height,
      bitrate: 6_000_000,
    });
    if (!codec) throw new Error("No compatible offline video encoder");
    const canvasSource = new CanvasSource(canvas, {
      codec,
      bitrate: 6_000_000,
      keyFrameInterval: 2,
    });
    output.addVideoTrack(canvasSource, { frameRate: 30 });

    const mixedAudio = await this.createMixedAudioBuffer();
    let audioSource: MediaAudioBufferSource | undefined;
    if (mixedAudio) {
      audioSource = new MediaAudioBufferSourceClass({
        codec: "opus",
        bitrate: 192_000,
      });
      output.addAudioTrack(audioSource);
    }

    const videoReaders = new Map<
      string,
      { input: MediaInput; iterator: AsyncIterator<VideoSample | null> }
    >();
    try {
      for (const scene of this.scenes()) {
        if (scene.kind !== "video" || !scene.videoBlob) continue;
        const input = new Input({
          source: new BlobSource(scene.videoBlob),
          formats: ALL_FORMATS,
        });
        const track = await input.getPrimaryVideoTrack();
        if (!track) {
          input.dispose();
          continue;
        }
        const sink = new VideoSampleSink(track);
        const frameCount = Math.ceil(scene.duration * 30);
        const timestamps = Array.from(
          { length: frameCount },
          (_, index) => index / 30,
        );
        videoReaders.set(scene.id, {
          input,
          iterator: sink
            .samplesAtTimestamps(timestamps)
            [Symbol.asyncIterator](),
        });
      }

      await output.start();
      if (audioSource && mixedAudio) await audioSource.add(mixedAudio);
      const frameDuration = 1 / 30;
      const frameCount = Math.ceil(this.duration() * 30);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not create export canvas");

      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        const time = frameIndex * frameDuration;
        const scene = this.sceneAt(time);
        if (scene?.item.kind === "video") {
          this.drawBackground(context, canvas);
          const reader = videoReaders.get(scene.item.id);
          const sample = reader ? (await reader.iterator.next()).value : null;
          if (sample) {
            sample.drawWithFit(context, { fit: "contain" });
            sample.close();
          }
        } else {
          this.draw(time, canvas);
        }
        await canvasSource.add(time, frameDuration, {
          keyFrame: frameIndex % 60 === 0,
        });
        if (frameIndex % 6 === 0) {
          this.status.set(
            `Fast export ${Math.round((frameIndex / frameCount) * 100)}%`,
          );
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }

      await output.finalize();
      if (!target.buffer) throw new Error("Encoder produced no output");
      this.downloadExport(new Blob([target.buffer], { type: "video/webm" }));
      this.status.set("Fast export complete");
    } finally {
      videoReaders.forEach(({ input }) => input.dispose());
      if (output.state !== "finalized" && output.state !== "canceled")
        await output.cancel().catch(() => undefined);
    }
  }

  private async exportVideoRealtime(): Promise<void> {
    if (
      typeof MediaRecorder === "undefined" ||
      !HTMLCanvasElement.prototype.captureStream
    ) {
      throw new Error(
        "Video export is unavailable in this browser. Try Chrome or Edge.",
      );
    }
    this.pause();
    this.seek(0);
    this.isExporting.set(true);
    this.status.set("Recording video…");
    await this.prepareSceneAssetsForExport();

    const canvas = document.createElement("canvas");
    canvas.width = 1920;
    canvas.height = 1080;
    const exportVideoElement = document.createElement("video");
    exportVideoElement.muted = true;
    exportVideoElement.playsInline = true;
    exportVideoElement.preload = "auto";
    this.draw(0, canvas, exportVideoElement, true);
    const stream = canvas.captureStream(30);
    let context: AudioContext | undefined;
    let recorder: MediaRecorder | undefined;
    let renderFrame = 0;
    const scheduledAudio: { source: AudioBufferSourceNode; offset: number }[] =
      [];
    const videoScenes = this.scenes().filter(
      (scene) => scene.kind === "video" && scene.videoBlob,
    );

    try {
      if (this.audioTracks().length || videoScenes.length) {
        context = new AudioContext();
        const destination = context.createMediaStreamDestination();
        destination.stream
          .getAudioTracks()
          .forEach((track) => stream.addTrack(track));
        let narrationOffset = 0;
        for (const track of this.audioTracks()) {
          try {
            const buffer = await context.decodeAudioData(
              await track.blob.arrayBuffer(),
            );
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(destination);
            scheduledAudio.push({ source, offset: narrationOffset });
            narrationOffset += buffer.duration;
          } catch {
            this.message.set(`Could not mix ${track.name}`);
          }
        }
        for (const scene of videoScenes) {
          try {
            const buffer = await context.decodeAudioData(
              await scene.videoBlob!.arrayBuffer(),
            );
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(destination);
            scheduledAudio.push({
              source,
              offset: this.sceneStart(this.scenes().indexOf(scene)),
            });
          } catch {
            // Some browsers cannot decode audio directly from every video container.
            this.message.set(
              `Video audio could not be mixed from ${scene.name}`,
            );
          }
        }
      }

      const mimeType = MediaRecorder.isTypeSupported(
        "video/webm;codecs=vp9,opus",
      )
        ? "video/webm;codecs=vp9,opus"
        : "video/webm";
      recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 5_000_000,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) =>
        event.data.size && chunks.push(event.data);
      let failRecording: (error: Error) => void = () => undefined;
      const failed = new Promise<never>((_, reject) => {
        failRecording = reject;
      });
      recorder.onerror = () =>
        failRecording(new Error("Video recording failed"));
      const complete = new Promise<void>(
        (resolve) => (recorder!.onstop = () => resolve()),
      );
      recorder.start(250);
      if (context) {
        scheduledAudio.forEach(({ source, offset }) => {
          source.start(context!.currentTime + offset);
        });
      }

      const exportStart = performance.now();
      await context?.resume();
      await Promise.race([
        failed,
        new Promise<void>((resolve, reject) => {
          const render = () => {
            try {
              const elapsed = (performance.now() - exportStart) / 1000;
              this.draw(elapsed, canvas, exportVideoElement, true);
              this.status.set(
                `Exporting ${Math.min(100, Math.round((elapsed / this.duration()) * 100))}%`,
              );
              if (elapsed >= this.duration()) return resolve();
              renderFrame = requestAnimationFrame(render);
            } catch (error) {
              reject(error);
            }
          };
          render();
        }),
      ]);

      recorder.stop();
      await Promise.race([complete, failed]);
      const blob = new Blob(chunks, { type: mimeType });
      this.downloadExport(blob);
      this.status.set("Export complete");
      this.seek(0);
    } finally {
      cancelAnimationFrame(renderFrame);
      if (recorder && recorder.state !== "inactive") recorder.stop();
      scheduledAudio.forEach(({ source }) => {
        try {
          source.stop();
        } catch {
          /* Already ended. */
        }
      });
      await context?.close();
      exportVideoElement.pause();
      exportVideoElement.removeAttribute("src");
      exportVideoElement.load();
      stream.getTracks().forEach((track) => track.stop());
    }
  }

  private async createMixedAudioBuffer(): Promise<AudioBuffer | undefined> {
    const videoScenes = this.scenes().filter(
      (scene) => scene.kind === "video" && scene.videoBlob,
    );
    if (!this.audioTracks().length && !videoScenes.length) return undefined;
    const sampleRate = 48_000;
    const context = new OfflineAudioContext(
      2,
      Math.ceil(this.duration() * sampleRate),
      sampleRate,
    );
    let addedAudio = false;
    let narrationOffset = 0;

    for (const track of this.audioTracks()) {
      try {
        const buffer = await context.decodeAudioData(
          await track.blob.arrayBuffer(),
        );
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.start(narrationOffset);
        narrationOffset += buffer.duration;
        addedAudio = true;
      } catch {
        this.message.set(`Could not mix ${track.name}`);
      }
    }
    for (const scene of videoScenes) {
      try {
        const buffer = await context.decodeAudioData(
          await scene.videoBlob!.arrayBuffer(),
        );
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.start(this.sceneStart(this.scenes().indexOf(scene)));
        addedAudio = true;
      } catch {
        // A silent video or unsupported container does not prevent video export.
      }
    }
    return addedAudio ? context.startRendering() : undefined;
  }

  private downloadExport(blob: Blob): void {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${this.safeFilename(this.projectName())}.webm`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  formatTime(seconds: number): string {
    const whole = Math.floor(seconds);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  }

  sceneStart(index: number): number {
    return this.scenes()
      .slice(0, index)
      .reduce((sum, scene) => sum + scene.duration, 0);
  }

  audioTrackStart(index: number): number {
    return this.audioTracks()
      .slice(0, index)
      .reduce((sum, track) => sum + track.duration, 0);
  }

  private tick = (): void => {
    if (!this.isPlaying()) return;
    const next = Math.min(
      (performance.now() - this.startedAt) / 1000,
      this.duration(),
    );
    this.currentTime.set(next);
    this.syncAudioAt(next, true);
    this.draw(next);
    if (next >= this.duration()) {
      this.pause();
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  private draw(
    time: number,
    targetCanvas?: HTMLCanvasElement,
    targetVideo?: HTMLVideoElement,
    exportMode = false,
  ): void {
    const canvas = targetCanvas ?? this.canvasRef?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    this.drawBackground(ctx, canvas);

    const scene = this.sceneAt(time);
    if (!scene) {
      ctx.fillStyle = "#78756d";
      ctx.textAlign = "center";
      ctx.font = "600 28px system-ui";
      ctx.fillText(
        "Add an image to begin your story",
        canvas.width / 2,
        canvas.height / 2,
      );
      return;
    }

    if (scene.item.kind === "video") {
      this.drawVideoScene(
        ctx,
        canvas,
        scene.item,
        Math.max(0, scene.progress * scene.item.duration),
        exportMode || this.isPlaying(),
        targetVideo,
      );
      return;
    }
    if (!targetVideo && this.activeVideoSceneId) {
      this.videoRef.nativeElement.pause();
      this.activeVideoSceneId = undefined;
    }

    const sketches = scene.item.assets.map((asset) =>
      this.sketchCache.get(asset.id),
    );
    if (sketches.some((sketch) => !sketch)) {
      scene.item.assets.forEach((asset) => this.ensureSketch(asset));
      ctx.fillStyle = "#78756d";
      ctx.textAlign = "center";
      ctx.font = "600 18px system-ui";
      ctx.fillText("Preparing image…", canvas.width / 2, canvas.height / 2);
      return;
    }

    {
      const padding = 124;
      const count = scene.item.assets.length;
      const columns = count === 1 ? 1 : 2;
      const rows = Math.ceil(count / columns);
      const gap = 70;
      const cellWidth =
        (canvas.width - padding * 2 - gap * (columns - 1)) / columns;
      const cellHeight =
        (canvas.height - padding * 2 - gap * (rows - 1)) / rows;
      const activeAsset = Math.min(
        count - 1,
        Math.floor(scene.progress * count),
      );
      const activeProgress = Math.max(
        0,
        Math.min(1, scene.progress * count - activeAsset),
      );

      scene.item.assets.forEach((asset, assetIndex) => {
        const sketch = this.sketchCache.get(asset.id);
        if (!sketch) return;
        const column = assetIndex % columns;
        const row = Math.floor(assetIndex / columns);
        const cellX = padding + column * (cellWidth + gap);
        const cellY = padding + row * (cellHeight + gap);
        const scale = Math.min(
          cellWidth / sketch.width,
          cellHeight / sketch.height,
        );
        const width = sketch.width * scale;
        const height = sketch.height * scale;
        const x = cellX + (cellWidth - width) / 2;
        const y = cellY + (cellHeight - height) / 2;
        const reveal =
          assetIndex < activeAsset
            ? 1
            : assetIndex === activeAsset
              ? activeProgress
              : 0;
        if (reveal <= 0) return;

        ctx.save();
        ctx.beginPath();
        const strips = 32;
        for (let row = 0; row < strips; row++) {
          const rowProgress = Math.max(0, Math.min(1, reveal * strips - row));
          const rowX = row % 2 === 0 ? x : x + width * (1 - rowProgress);
          ctx.rect(
            rowX,
            y + (height / strips) * row,
            width * rowProgress,
            height / strips + 1,
          );
        }
        ctx.clip();
        ctx.drawImage(sketch, x, y, width, height);
        ctx.restore();

        if (reveal < 1) {
          const activeRow = Math.min(strips - 1, Math.floor(reveal * strips));
          const rowProgress = (reveal * strips) % 1;
          const direction = activeRow % 2 === 0 ? 1 : -1;
          const baseProgress = direction === 1 ? rowProgress : 1 - rowProgress;
          // Layer several small oscillations over the forward pass. The tip makes
          // short loops and back-strokes like a person building up pencil lines,
          // while still advancing through the page at a predictable rate.
          const sketchPhase = rowProgress * Math.PI * 14 + activeRow * 0.73;
          const horizontalStroke =
            Math.sin(sketchPhase) * Math.min(24, width * 0.022);
          const verticalStroke =
            Math.cos(sketchPhase * 0.82) * (height / strips) * 0.7;
          const pencilX =
            x + width * baseProgress + horizontalStroke * direction;
          const pencilY =
            y + (height / strips) * (activeRow + 0.55) + verticalStroke;
          const handAngle = Math.sin(sketchPhase * 0.55) * 0.075;
          this.drawHand(ctx, pencilX, pencilY, handAngle);
        }
      });
    }
  }

  private drawHand(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle = 0,
  ): void {
    if (!this.handImage.complete || !this.handImage.naturalWidth) return;
    // Anchor the top-down marker tip to the active reveal path. The hand and
    // wrist then naturally extend down and to the right, as in whiteboard videos.
    const scale = 0.62;
    const tipX = 654;
    const tipY = 35;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.drawImage(
      this.handImage,
      -tipX * scale,
      -tipY * scale,
      this.handImage.naturalWidth * scale,
      this.handImage.naturalHeight * scale,
    );
    ctx.restore();
  }

  private buildBackgroundTemplates(): {
    id: string;
    name: string;
    base: string;
    accent: string;
    pattern: "plain" | "paper" | "dots" | "lines" | "grid" | "chalk";
  }[] {
    const templates: {
      id: string;
      name: string;
      base: string;
      accent: string;
      pattern: "plain" | "paper" | "dots" | "lines" | "grid" | "chalk";
    }[] = [
      {
        id: "plain",
        name: "Clean white",
        base: "#fbfaf5",
        accent: "#d9d7ce",
        pattern: "plain" as const,
      },
      {
        id: "warm",
        name: "Warm paper",
        base: "#f2e5cd",
        accent: "#80623e",
        pattern: "paper" as const,
      },
      {
        id: "grid",
        name: "Dot grid",
        base: "#fbfaf5",
        accent: "#5b7482",
        pattern: "dots" as const,
      },
      {
        id: "notebook",
        name: "Notebook",
        base: "#fffdf7",
        accent: "#5d97bb",
        pattern: "lines" as const,
      },
      {
        id: "chalkboard",
        name: "Chalkboard",
        base: "#183b34",
        accent: "#ffffff",
        pattern: "chalk" as const,
      },
    ];
    const palettes = [
      ["Ivory", "#fffaf0", "#b99a68"],
      ["Sand", "#ead9b8", "#876b43"],
      ["Blush", "#f8e7e2", "#b16c6c"],
      ["Rose", "#f4dce3", "#a85b75"],
      ["Lavender", "#ece7f7", "#76679b"],
      ["Lilac", "#e3daf2", "#70588d"],
      ["Sky", "#e6f2fa", "#4e7f9d"],
      ["Ocean", "#dceef0", "#3c7479"],
      ["Mint", "#e3f1e8", "#4f8063"],
      ["Sage", "#dfe7d7", "#657558"],
      ["Lemon", "#fff6cf", "#9b812e"],
      ["Peach", "#f9e1cf", "#a26745"],
      ["Clay", "#ead6ca", "#865b49"],
      ["Stone", "#e7e5df", "#6e6b63"],
      ["Slate", "#dce2e7", "#566676"],
      ["Night", "#202637", "#b8c8ef"],
      ["Forest", "#203d32", "#b9d6c7"],
      ["Plum", "#3d283e", "#e3bddf"],
      ["Cocoa", "#49372f", "#ead1bd"],
    ] as const;
    const patterns = [
      ["Plain", "plain"],
      ["Paper", "paper"],
      ["Dots", "dots"],
      ["Lines", "lines"],
      ["Grid", "grid"],
    ] as const;
    palettes.forEach(([paletteName, base, accent], paletteIndex) => {
      patterns.forEach(([patternName, pattern]) => {
        templates.push({
          id: `theme-${paletteIndex}-${pattern}`,
          name: `${paletteName} ${patternName}`,
          base,
          accent,
          pattern,
        });
      });
    });
    return templates;
  }

  private drawBackground(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
  ): void {
    const id = this.backgroundId();
    const template = this.backgroundTemplates.find((item) => item.id === id);
    if (
      template &&
      !["plain", "warm", "grid", "notebook", "chalkboard"].includes(id)
    ) {
      ctx.fillStyle = template.base;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = template.accent;
      ctx.fillStyle = template.accent;
      ctx.globalAlpha = template.pattern === "plain" ? 0 : 0.18;
      if (template.pattern === "dots" || template.pattern === "paper") {
        const spacing = template.pattern === "dots" ? 44 : 29;
        const radius = template.pattern === "dots" ? 2.1 : 1;
        for (let y = spacing / 2; y < canvas.height; y += spacing) {
          for (let x = spacing / 2; x < canvas.width; x += spacing) {
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (template.pattern === "lines" || template.pattern === "grid") {
        ctx.lineWidth = 2;
        for (let y = 54; y < canvas.height; y += 54) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(canvas.width, y);
          ctx.stroke();
        }
        if (template.pattern === "grid") {
          for (let x = 54; x < canvas.width; x += 54) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, canvas.height);
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
      return;
    }
    if (id === "chalkboard") {
      ctx.fillStyle = "#183b34";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "rgba(255,255,255,0.025)";
      ctx.lineWidth = 3;
      for (let y = 25; y < canvas.height; y += 37) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(
          canvas.width * 0.3,
          y - 4,
          canvas.width * 0.7,
          y + 4,
          canvas.width,
          y,
        );
        ctx.stroke();
      }
      return;
    }

    ctx.fillStyle = id === "warm" ? "#f2e5cd" : "#fbfaf5";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (id === "grid") {
      ctx.fillStyle = "rgba(91, 116, 130, 0.28)";
      for (let y = 34; y < canvas.height; y += 48) {
        for (let x = 34; x < canvas.width; x += 48) {
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      return;
    }

    if (id === "notebook") {
      ctx.strokeStyle = "rgba(93, 151, 187, 0.22)";
      ctx.lineWidth = 2;
      for (let y = 92; y < canvas.height; y += 58) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(206, 81, 73, 0.35)";
      ctx.beginPath();
      ctx.moveTo(145, 0);
      ctx.lineTo(145, canvas.height);
      ctx.stroke();
      return;
    }

    if (id === "warm") {
      ctx.fillStyle = "rgba(103, 72, 35, 0.045)";
      for (let y = 18; y < canvas.height; y += 31) {
        for (let x = (y % 62) + 12; x < canvas.width; x += 67)
          ctx.fillRect(x, y, 2, 2);
      }
      return;
    }

    if (
      id === "custom" &&
      this.customBackgroundImage.complete &&
      this.customBackgroundImage.naturalWidth
    ) {
      const image = this.customBackgroundImage;
      const scale = Math.max(
        canvas.width / image.naturalWidth,
        canvas.height / image.naturalHeight,
      );
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      ctx.drawImage(
        image,
        (canvas.width - width) / 2,
        (canvas.height - height) / 2,
        width,
        height,
      );
    }
  }

  private drawVideoScene(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    scene: Scene,
    localTime: number,
    shouldPlay: boolean,
    targetVideo?: HTMLVideoElement,
  ): void {
    if (!scene.videoUrl) return;
    const video = targetVideo ?? this.videoRef.nativeElement;
    const activeSceneId = targetVideo
      ? video.dataset["sceneId"]
      : this.activeVideoSceneId;
    if (activeSceneId !== scene.id) {
      video.pause();
      video.src = scene.videoUrl;
      video.muted = !!targetVideo;
      if (targetVideo) {
        video.dataset["sceneId"] = scene.id;
      } else {
        this.activeVideoSceneId = scene.id;
        video.onloadeddata = () => this.draw(this.currentTime());
        video.onseeked = () => this.draw(this.currentTime());
      }
    }
    if (Number.isFinite(video.duration)) {
      const target = Math.min(localTime, Math.max(0, video.duration - 0.02));
      if (Math.abs(video.currentTime - target) > 0.3)
        video.currentTime = target;
    }
    if (shouldPlay && video.paused) void video.play().catch(() => undefined);
    if (!shouldPlay && !video.paused) video.pause();
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const scale = Math.min(
      canvas.width / video.videoWidth,
      canvas.height / video.videoHeight,
    );
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    ctx.drawImage(
      video,
      (canvas.width - width) / 2,
      (canvas.height - height) / 2,
      width,
      height,
    );
  }

  private readVideoDuration(scene: Scene): void {
    if (!scene.videoUrl) return;
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = scene.videoUrl;
    probe.onloadedmetadata = async () => {
      let duration = probe.duration;
      if (!Number.isFinite(duration) && scene.videoBlob) {
        try {
          duration = await this.mediaDuration(scene.videoBlob);
        } catch {
          this.message.set(`Could not read ${scene.name}`);
        }
      }
      if (
        !this.destroyed &&
        this.scenes().some((item) => item.id === scene.id) &&
        Number.isFinite(duration) &&
        duration > 0
      ) {
        this.scenes.update((items) =>
          items.map((item) =>
            item.id === scene.id
              ? { ...item, duration: Number(duration.toFixed(3)) }
              : item,
          ),
        );
        this.queueSave();
        this.draw(this.currentTime());
      }
      probe.removeAttribute("src");
      probe.load();
    };
    probe.onerror = () => this.message.set(`Could not read ${scene.name}`);
  }

  private ensureSketch(asset: Asset): void {
    if (this.pendingSketches.has(asset.id)) return;
    this.pendingSketches.add(asset.id);
    const image = new Image();
    image.src = asset.url;
    image.onload = () => {
      if (
        this.destroyed ||
        !this.scenes().some((scene) =>
          scene.assets.some((item) => item.id === asset.id),
        )
      )
        return;
      const output = document.createElement("canvas");
      output.width = image.naturalWidth;
      output.height = image.naturalHeight;
      const context = output.getContext("2d");
      if (!context) return;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, output.width, output.height);
      this.sketchCache.set(asset.id, output);
      this.pendingSketches.delete(asset.id);
      this.draw(this.currentTime());
    };
    image.onerror = () => {
      this.pendingSketches.delete(asset.id);
      this.message.set(`Could not read ${asset.name}`);
    };
  }

  private async prepareSceneAssetsForExport(): Promise<void> {
    const missing = this.scenes()
      .filter((scene) => scene.kind === "whiteboard")
      .flatMap((scene) => scene.assets)
      .filter((asset) => !this.sketchCache.has(asset.id));
    await Promise.all(
      missing.map(
        (asset) =>
          new Promise<void>((resolve, reject) => {
            const image = new Image();
            image.src = asset.url;
            image.onload = () => {
              const output = document.createElement("canvas");
              output.width = image.naturalWidth;
              output.height = image.naturalHeight;
              const context = output.getContext("2d");
              if (!context)
                return reject(new Error(`Could not prepare ${asset.name}`));
              context.imageSmoothingEnabled = true;
              context.imageSmoothingQuality = "high";
              context.drawImage(image, 0, 0);
              this.sketchCache.set(asset.id, output);
              resolve();
            };
            image.onerror = () =>
              reject(new Error(`Could not load ${asset.name}`));
          }),
      ),
    );
  }

  private sceneAt(time: number): { item: Scene; progress: number } | undefined {
    let cursor = 0;
    for (const item of this.scenes()) {
      if (time < cursor + item.duration) {
        return { item, progress: (time - cursor) / item.duration };
      }
      cursor += item.duration;
    }
    const item = this.scenes().at(-1);
    return item ? { item, progress: 1 } : undefined;
  }

  private queueSave(): void {
    if (this.destroyed) return;
    this.hasUnsavedChanges = true;
    this.status.set("Saving…");
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), 350);
  }

  private async save(): Promise<boolean> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.hasUnsavedChanges = false;
    const project: SavedProject = {
      id: this.currentProjectId(),
      name: this.projectName() || "Untitled project",
      updatedAt: Date.now(),
      scenes: this.scenes().map((scene) => ({
        id: scene.id,
        name: scene.name,
        duration: scene.duration,
        kind: scene.kind,
        assets: scene.assets.map(({ url: _url, ...asset }) => asset),
        videoBlob: scene.videoBlob,
      })),
      audioTracks: this.audioTracks().map(({ url: _url, ...track }) => track),
      background: {
        id: this.backgroundId(),
        name: this.customBackgroundName(),
        blob: this.customBackgroundBlob,
      },
    };
    const operation = this.saveChain.then(() => this.store.save(project));
    this.saveChain = operation.catch(() => undefined);
    try {
      await operation;
    } catch {
      this.hasUnsavedChanges = true;
      this.status.set("Could not save");
      this.message.set(
        "Could not save this project. Free browser storage or allow site storage, then try again.",
      );
      return false;
    }
    if (this.destroyed) return true;
    this.projects.update((projects) =>
      [
        { id: project.id, name: project.name, updatedAt: project.updatedAt },
        ...projects.filter((item) => item.id !== project.id),
      ].sort((a, b) => b.updatedAt - a.updatedAt),
    );
    this.status.set("Saved locally");
    return true;
  }

  private async restore(): Promise<void> {
    const available = await this.store.list();
    this.projects.set(
      available.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
    );
    const preferred = localStorage.getItem("scribble-studio-current-project");
    const id = available.some((project) => project.id === preferred)
      ? preferred!
      : (available[0]?.id ?? "local-project");
    await this.loadProject(id);
  }

  private async loadProject(id: string): Promise<void> {
    this.clearRuntimeProject();
    this.currentProjectId.set(id);
    localStorage.setItem("scribble-studio-current-project", id);
    const saved = await this.store.load(id);
    if (!saved) {
      this.draw(0);
      await this.save();
      return;
    }
    this.projectName.set(saved.name);
    if (saved.background) {
      this.backgroundId.set(saved.background.id);
      this.customBackgroundName.set(saved.background.name);
      if (saved.background.blob) {
        this.customBackgroundBlob = saved.background.blob;
        this.customBackgroundUrl = URL.createObjectURL(saved.background.blob);
        this.customBackgroundImage.src = this.customBackgroundUrl;
        this.customBackgroundImage.onload = () => this.draw(this.currentTime());
      }
    }
    this.scenes.set(
      saved.scenes
        .map((scene) => {
          const savedAssets =
            scene.assets ??
            (scene.blob
              ? [
                  {
                    id: crypto.randomUUID(),
                    name: scene.name,
                    blob: scene.blob,
                  },
                ]
              : []);
          return {
            id: scene.id,
            name: scene.name,
            duration: scene.duration,
            kind: scene.kind ?? "whiteboard",
            assets: savedAssets.map((asset) => ({
              ...asset,
              url: URL.createObjectURL(asset.blob),
            })),
            videoBlob: scene.videoBlob,
            videoUrl: scene.videoBlob
              ? URL.createObjectURL(scene.videoBlob)
              : undefined,
          };
        })
        .filter((scene) =>
          scene.kind === "video" ? !!scene.videoBlob : scene.assets.length,
        ),
    );
    this.scenes()
      .filter((scene) => scene.kind === "video" && !scene.duration)
      .forEach((scene) => this.readVideoDuration(scene));
    const savedTracks =
      saved.audioTracks ??
      (saved.audioBlob
        ? [
            {
              id: crypto.randomUUID(),
              name: saved.audioName ?? "Audio track",
              blob: saved.audioBlob,
              duration: 0,
            },
          ]
        : []);
    this.audioTracks.set(
      savedTracks.map((track) => ({
        ...track,
        url: URL.createObjectURL(track.blob),
      })),
    );
    this.audioTracks().forEach((track) => {
      if (!track.duration) this.readAudioDuration(track);
    });
    this.draw(0);
  }

  private addAudioTrack(blob: Blob, name: string): void {
    const track: AudioTrack = {
      id: crypto.randomUUID(),
      name,
      blob,
      duration: 0,
      url: URL.createObjectURL(blob),
    };
    this.audioTracks.update((tracks) => [...tracks, track]);
    this.readAudioDuration(track);
    this.queueSave();
  }

  private async mediaDuration(blob: Blob): Promise<number> {
    const { ALL_FORMATS, BlobSource, Input } = await import("mediabunny");
    const input = new Input({
      source: new BlobSource(blob),
      formats: ALL_FORMATS,
    });
    try {
      const duration = await input.computeDuration();
      if (!Number.isFinite(duration) || duration <= 0)
        throw new Error("Invalid media duration");
      return duration;
    } finally {
      input.dispose();
    }
  }

  private readAudioDuration(track: AudioTrack): void {
    const probe = new Audio(track.url);
    probe.onloadedmetadata = async () => {
      let duration = probe.duration;
      if (!Number.isFinite(duration)) {
        try {
          duration = await this.mediaDuration(track.blob);
        } catch {
          this.message.set(`Could not read ${track.name}`);
        }
      }
      if (
        !this.destroyed &&
        this.audioTracks().some((item) => item.id === track.id) &&
        Number.isFinite(duration)
      ) {
        this.audioTracks.update((tracks) =>
          tracks.map((item) =>
            item.id === track.id ? { ...item, duration } : item,
          ),
        );
        this.queueSave();
      }
      probe.removeAttribute("src");
      probe.load();
    };
    probe.onerror = () => this.message.set(`Could not read ${track.name}`);
  }

  private syncAudioAt(time: number, shouldPlay: boolean): void {
    let cursor = 0;
    const track = this.audioTracks().find((item) => {
      const end = cursor + item.duration;
      if (time < end || (item === this.audioTracks().at(-1) && time === end))
        return true;
      cursor = end;
      return false;
    });
    const audio = this.audioRef.nativeElement;
    if (!track || !track.duration) {
      audio.pause();
      return;
    }
    const localTime = Math.max(0, Math.min(track.duration, time - cursor));
    if (this.activeAudioTrackId !== track.id) {
      audio.pause();
      audio.src = track.url;
      this.activeAudioTrackId = track.id;
    }
    if (Math.abs(audio.currentTime - localTime) > 0.35)
      audio.currentTime = localTime;
    if (shouldPlay && audio.paused) void audio.play().catch(() => undefined);
  }

  private clearRuntimeProject(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.hasUnsavedChanges = false;
    this.pause();
    this.revokeUrls();
    this.sketchCache.clear();
    this.pendingSketches.clear();
    this.scenes.set([]);
    this.audioTracks.set([]);
    this.selectedIndex.set(0);
    this.currentTime.set(0);
    this.projectName.set("Untitled project");
    this.activeAudioTrackId = undefined;
    this.audioRef.nativeElement.removeAttribute("src");
    this.activeVideoSceneId = undefined;
    this.videoRef.nativeElement.removeAttribute("src");
    this.customBackgroundBlob = undefined;
    this.customBackgroundUrl = undefined;
    this.customBackgroundName.set("");
    this.customBackgroundImage.removeAttribute("src");
    this.backgroundId.set("plain");
  }

  private revokeUrls(): void {
    this.scenes().forEach((scene) => {
      scene.assets.forEach((asset) => URL.revokeObjectURL(asset.url));
      if (scene.videoUrl) URL.revokeObjectURL(scene.videoUrl);
    });
    this.audioTracks().forEach((track) => URL.revokeObjectURL(track.url));
    if (this.customBackgroundUrl) URL.revokeObjectURL(this.customBackgroundUrl);
  }

  private safeFilename(value: string): string {
    return (
      value
        .trim()
        .replace(/[^a-z0-9]+/gi, "-")
        .replace(/^-|-$/g, "")
        .toLowerCase() || "video"
    );
  }
}
