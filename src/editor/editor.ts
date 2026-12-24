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
import { boardAppearance, boardPoint, fitBoardsToAudio } from "./whiteboard";
import {
  BoardStroke,
  Clip,
  ClipKind,
  EditorProject,
  Keyframe,
  MediaAsset,
  Track,
  clamp,
  closeTrackGaps,
  dissolveClips,
  emptyProject,
  formatTime,
  isActive,
  newClip,
  newTrack,
  parseSubtitles,
  projectDuration,
  roundTime,
  snapTime,
  sourceTime,
  splitClip,
  subtitlesToSrt,
  transformAt,
  trimClip,
  uid,
  validateProject,
  whiteboardStyle,
} from "./model";
import {
  EditorStore,
  ProjectSummary,
  decodeProject,
  download,
  encodeProject,
  filename,
} from "./storage";
import {
  MediaLibrary,
  ScheduledSound,
  liveSources,
  scheduleAudio,
} from "./media";
import { Compositor } from "./compositor";
import { renderVideo } from "./exporter";
import { ProjectStore, SavedProject } from "../whiteboard/project-store";

type DragState = {
  type: "clip" | "canvas";
  before: EditorProject;
  clips: Clip[];
  x: number;
  y: number;
  scroll: number;
  edge: "move" | "left" | "right";
  changed: boolean;
};
@Component({
  selector: "app-video-editor",
  imports: [FormsModule],
  templateUrl: "./editor.html",
  styleUrl: "./editor.css",
})
export class VideoEditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild("preview") private preview!: ElementRef<HTMLCanvasElement>;
  @ViewChild("timelineScroll")
  private timelineScroll?: ElementRef<HTMLDivElement>;
  readonly project = signal<EditorProject>(emptyProject());
  readonly ready = signal(false);
  readonly busy = signal(false);
  readonly playing = signal(false);
  readonly playhead = signal(0);
  readonly selection = signal<string[]>([]);
  readonly selectedMedia = signal("");
  readonly selectedTrack = signal("");
  @ViewChild("tools") private tools?: ElementRef<HTMLDivElement>;
  readonly panel = signal<"media" | "titles" | "whiteboard" | "projects">(
    "media",
  );
  readonly themes = [
    ["plain", "Plain white", ""],
    ["warm", "Warm paper", "⋰"],
    ["grid", "Dotted paper", "⠿"],
    ["notebook", "Notebook", "≡"],
    ["theme-6-grid", "Blue grid", "▦"],
    ["chalkboard", "Chalkboard", "✎"],
  ].map(([id, name, glyph]) => ({ id, name, glyph, ...whiteboardStyle(id) }));
  readonly groupImages = signal(false);
  readonly sceneSeconds = signal(5);
  readonly penBoard = signal("");
  readonly penColor = signal("#325ac8");
  readonly penWidth = signal(8);
  readonly images = computed(() =>
    this.project().media.filter((m) => m.kind === "image"),
  );
  readonly boards = computed(() =>
    this.project()
      .clips.filter((c) => c.kind === "whiteboard")
      .sort((a, b) => a.start - b.start),
  );
  readonly boardImages = computed(() =>
    (this.selected()?.mediaIds ?? [])
      .map((id) => this.images().find((a) => a.id === id))
      .filter((a): a is MediaAsset => !!a),
  );
  private ink?: { id: string; pointer: number; stroke: BoardStroke };
  private previewEnd?: number;
  private legacyStore = new ProjectStore();
  readonly search = signal("");
  readonly mediaFilter = signal("all");
  readonly status = signal("Opening local projects…");
  readonly message = signal("");
  readonly zoom = signal(48);
  readonly snapping = signal(true);
  readonly ripple = signal(false);
  readonly loop = signal(false);
  readonly exportOpen = signal(false);
  readonly helpOpen = signal(false);
  readonly exportFormat = signal<"webm" | "mp4">("webm");
  readonly exportMode = signal<"auto" | "realtime">("auto");
  readonly exportProgress = signal(0);
  readonly exportStage = signal("");
  readonly exporting = signal(false);
  readonly exportStart = signal(0);
  readonly exportEnd = signal(0);
  readonly exportQuality = signal(6000000);
  readonly recording = signal<"microphone" | "screen" | "camera" | null>(null);
  readonly recordingSeconds = signal(0);
  readonly capturePending = signal(false);
  readonly includeMicrophone = signal(true);
  readonly projects = signal<ProjectSummary[]>([]);
  readonly legacyProjects = signal<SavedProject[]>([]);
  readonly storageBytes = signal("");
  readonly historyVersion = signal(0);
  readonly mediaVersion = signal(0);
  readonly duration = computed(() => projectDuration(this.project().clips));
  readonly selected = computed(() =>
    this.project().clips.find((c) => c.id === this.selection()[0]),
  );
  readonly selectedLocked = computed(() =>
    this.project().tracks.some(
      (t) => t.id === this.selected()?.trackId && t.locked,
    ),
  );
  readonly selectedTransform = computed(() => {
    const c = this.selected();
    return c
      ? transformAt(
          { ...c, animation: "none", fadeIn: 0, fadeOut: 0 },
          clamp(this.playhead() - c.start, 0, c.duration),
        )
      : undefined;
  });
  readonly selectedAsset = computed(() =>
    this.project().media.find((m) => m.id === this.selected()?.mediaId),
  );
  readonly displayTracks = computed(() => [
    ...this.project()
      .tracks.filter((t) => t.kind === "visual")
      .reverse(),
    ...this.project().tracks.filter((t) => t.kind === "audio"),
  ]);
  readonly filteredMedia = computed(() =>
    this.project().media.filter(
      (m) =>
        (this.mediaFilter() === "all" || m.kind === this.mediaFilter()) &&
        m.name.toLowerCase().includes(this.search().toLowerCase()),
    ),
  );
  readonly timelineSeconds = computed(() =>
    Math.max(20, Math.ceil((this.duration() + 4) / 5) * 5),
  );
  readonly timelineWidth = computed(() => this.timelineSeconds() * this.zoom());
  readonly ticks = computed(() => {
    const step = this.zoom() >= 60 ? 1 : this.zoom() >= 25 ? 5 : 10;
    return Array.from(
      { length: Math.floor(this.timelineSeconds() / step) + 1 },
      (_, i) => i * step,
    );
  });
  readonly canUndo = computed(() => {
    this.historyVersion();
    return this.undoStack.length > 0;
  });
  readonly canRedo = computed(() => {
    this.historyVersion();
    return this.redoStack.length > 0;
  });
  readonly titlePresets = [
    {
      id: "title",
      label: "Opening title",
      text: "A story worth telling",
      detail: "Centered · bold",
    },
    {
      id: "lower",
      label: "Lower third",
      text: "Your name\nYour story, your perspective",
      detail: "Name + description",
    },
    {
      id: "caption",
      label: "Subtitle",
      text: "Add your caption here",
      detail: "Readable · bottom center",
    },
    {
      id: "chapter",
      label: "Chapter card",
      text: "CHAPTER ONE",
      detail: "Serif · cinematic",
    },
  ];
  private store = new EditorStore();
  private library = new MediaLibrary(() => this.draw());
  private compositor = new Compositor(() => this.draw());
  private undoStack: EditorProject[] = [];
  private redoStack: EditorProject[] = [];
  private clipboard: Clip[] = [];
  private lastEditKey = "";
  private lastEditAt = 0;
  private dirty = false;
  private revision = 0;
  private backedUpRevision = -1;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saveChain: Promise<boolean> = Promise.resolve(true);
  private frame = 0;
  private playbackOrigin = 0;
  private audioContext?: AudioContext;
  private sounds: ScheduledSound[] = [];
  private playToken = 0;
  private destroyed = false;
  private drag?: DragState;
  private exportController?: AbortController;
  private recorder?: MediaRecorder;
  private captureStreams: MediaStream[] = [];
  private captureContext?: AudioContext;
  private recordTimer?: ReturnType<typeof setInterval>;
  private captureAt = 0;
  private captureStarted = 0;
  readonly time = formatTime;
  readonly seconds = roundTime;

  async ngAfterViewInit(): Promise<void> {
    try {
      const projects = await this.store.list();
      this.projects.set(projects);
      let preferred: string | null = null;
      try {
        preferred = localStorage.getItem("indicamind-editor-project");
      } catch {}
      const id =
        projects.find((p) => p.id === preferred)?.id ?? projects[0]?.id;
      const saved = id ? await this.store.load(id) : undefined;
      if (saved) this.adopt(validateProject(saved));
      else {
        this.selectedTrack.set(this.project().tracks[0].id);
        await this.persist();
      }
      this.status.set("Saved on this device");
    } catch {
      this.status.set("Browser storage unavailable");
      this.message.set(
        "Allow site storage to autosave. You can still edit and download a project backup.",
      );
      this.selectedTrack.set(this.project().tracks[0].id);
    }
    this.ready.set(true);
    await this.compositor.ready();
    this.draw();
    void import("mediabunny");
    void this.updateStorage();
  }
  private snapshot(p = this.project()): EditorProject {
    return {
      ...p,
      media: [...p.media],
      clips: structuredClone(p.clips),
      tracks: structuredClone(p.tracks),
      markers: structuredClone(p.markers),
      settings: { ...p.settings },
    };
  }
  private change(update: (p: EditorProject) => EditorProject, key = ""): void {
    if (this.exporting() || this.busy() || this.drag || this.ink) return;
    this.pause();
    const before = this.project();
    const next = update(this.snapshot(before));
    if (next === before) return;
    if (
      !key ||
      key !== this.lastEditKey ||
      performance.now() - this.lastEditAt > 600
    ) {
      this.undoStack.push(this.snapshot(before));
      if (this.undoStack.length > 70) this.undoStack.shift();
    }
    this.lastEditKey = key;
    this.lastEditAt = performance.now();
    this.redoStack = [];
    this.project.set(next);
    this.historyVersion.update((n) => n + 1);
    this.changed();
  }
  private changed(): void {
    this.revision++;
    this.dirty = true;
    this.status.set("Saving…");
    this.queueSave();
    if (this.playhead() > this.duration()) this.playhead.set(this.duration());
    this.draw();
  }
  private queueSave(): void {
    clearTimeout(this.saveTimer);
    if (!this.destroyed)
      this.saveTimer = setTimeout(() => void this.persist(), 350);
  }
  private async persist(): Promise<boolean> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const revision = this.revision;
    const project = this.snapshot();
    project.updatedAt = Date.now();
    const operation = this.saveChain.then(async () => {
      try {
        await this.store.save(project);
        if (!this.destroyed && this.project().id === project.id) {
          if (revision === this.revision) {
            this.dirty = false;
            this.status.set("Saved on this device");
          }
          this.projects.update((items) =>
            [
              {
                id: project.id,
                name: project.name,
                updatedAt: project.updatedAt,
                duration: projectDuration(project.clips),
              },
              ...items.filter((p) => p.id !== project.id),
            ].sort((a, b) => b.updatedAt - a.updatedAt),
          );
        }
        return true;
      } catch {
        if (!this.destroyed) {
          this.status.set("Save failed");
          this.message.set(
            "Browser storage could not save this project. Free some space or download a project backup.",
          );
        }
        return false;
      }
    });
    this.saveChain = operation;
    return operation;
  }
  async canLeave(): Promise<boolean> {
    if (
      this.exporting() ||
      this.busy() ||
      this.recording() ||
      this.capturePending()
    ) {
      this.message.set(
        "Finish importing, stop recording, or cancel the export before leaving.",
      );
      return false;
    }
    if (!this.ready()) return false;
    await this.saveChain;
    this.pause();
    return (
      !this.dirty || this.backedUpRevision === this.revision || this.persist()
    );
  }
  @HostListener("window:pagehide") onPageHide(): void {
    if (this.ready() && this.dirty) void this.persist();
  }
  @HostListener("window:beforeunload", ["$event"]) beforeUnload(
    event: BeforeUnloadEvent,
  ): void {
    if (
      (this.dirty && this.backedUpRevision !== this.revision) ||
      this.exporting() ||
      this.recording()
    ) {
      event.preventDefault();
      event.returnValue = "";
    }
  }
  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.saveTimer);
    this.pause();
    this.exportController?.abort();
    this.releaseCapture();
    this.library.dispose();
  }
  private adopt(project: EditorProject): void {
    this.pause();
    clearTimeout(this.saveTimer);
    this.library.dispose();
    this.library = new MediaLibrary(() => this.draw());
    this.penBoard.set("");
    this.ink = undefined;
    this.project.set(project);
    this.selection.set([]);
    this.selectedMedia.set("");
    this.selectedTrack.set(project.tracks[0]?.id ?? "");
    this.playhead.set(0);
    this.undoStack = [];
    this.redoStack = [];
    this.historyVersion.update((n) => n + 1);
    this.dirty = false;
    this.lastEditKey = "";
    this.revision++;
    try {
      localStorage.setItem("indicamind-editor-project", project.id);
    } catch {}
    for (const asset of project.media) {
      this.library.url(asset);
      if (asset.kind === "image")
        void this.library.image(asset).catch((error) => this.notify(error));
    }
    this.mediaVersion.update((n) => n + 1);
    this.draw();
  }
  private operationAllowed(): boolean {
    return (
      this.ready() &&
      !this.busy() &&
      !this.exporting() &&
      !this.recording() &&
      !this.capturePending() &&
      !this.ink
    );
  }
  private notify(error: unknown): void {
    this.message.set(error instanceof Error ? error.message : String(error));
  }
  async newProject(): Promise<void> {
    if (
      !this.operationAllowed() ||
      (this.dirty &&
        this.backedUpRevision !== this.revision &&
        !(await this.persist()))
    )
      return;
    const p = emptyProject("Untitled film " + (this.projects().length + 1));
    this.adopt(p);
    await this.persist();
    this.showPanel("media");
  }
  async switchProject(id: string): Promise<void> {
    if (
      id === this.project().id ||
      !this.operationAllowed() ||
      (this.dirty &&
        this.backedUpRevision !== this.revision &&
        !(await this.persist()))
    )
      return;
    try {
      const saved = await this.store.load(id);
      if (saved) this.adopt(validateProject(saved));
      this.status.set("Saved on this device");
    } catch (e) {
      this.notify(e);
    }
  }
  async deleteProject(): Promise<void> {
    if (
      !this.operationAllowed() ||
      !confirm(
        "Delete “" +
          this.project().name +
          "” from this browser? Download a project backup first if you need a copy.",
      )
    )
      return;
    clearTimeout(this.saveTimer);
    await this.saveChain;
    try {
      await this.store.delete(this.project().id);
      const list = await this.store.list();
      this.projects.set(list);
      const next = list[0] ? await this.store.load(list[0].id) : undefined;
      this.adopt(next ?? emptyProject());
      if (!next) await this.persist();
      this.message.set("Project deleted from this device.");
    } catch (e) {
      this.notify(e);
    }
  }
  rename(value: string): void {
    this.change((p) => ({ ...p, name: value.slice(0, 200) }), "project-name");
  }
  undo(): void {
    if (!this.operationAllowed() || !this.undoStack.length) return;
    this.pause();
    this.redoStack.push(this.snapshot());
    this.project.set(this.undoStack.pop()!);
    this.selection.set(
      this.selection().filter((id) =>
        this.project().clips.some((c) => c.id === id),
      ),
    );
    this.lastEditKey = "";
    this.historyVersion.update((n) => n + 1);
    this.changed();
  }
  redo(): void {
    if (!this.operationAllowed() || !this.redoStack.length) return;
    this.pause();
    this.undoStack.push(this.snapshot());
    this.project.set(this.redoStack.pop()!);
    this.lastEditKey = "";
    this.historyVersion.update((n) => n + 1);
    this.changed();
  }
  select(id: string, multi = false): void {
    this.selection.set(
      multi
        ? this.selection().includes(id)
          ? this.selection().filter((x) => x !== id)
          : [...this.selection(), id]
        : [id],
    );
    const clip = this.project().clips.find((c) => c.id === id);
    if (clip) this.selectedTrack.set(clip.trackId);
    if (clip?.kind === "whiteboard" && !multi && this.panel() !== "whiteboard")
      this.showPanel("whiteboard");
    this.draw();
  }
  clipsFor(trackId: string): Clip[] {
    return this.project()
      .clips.filter((c) => c.trackId === trackId)
      .sort((a, b) => a.start - b.start);
  }
  mediaFor(clip: Clip): MediaAsset | undefined {
    return this.project().media.find(
      (m) => m.id === clip.mediaId || m.id === clip.mediaIds?.[0],
    );
  }
  thumbnail(asset: MediaAsset): string {
    this.mediaVersion();
    return (
      this.library.thumbnails.get(asset.id) ??
      (asset.kind === "image" ? this.library.url(asset) : "")
    );
  }
  wave(clip: Clip): number[] {
    const asset = this.mediaFor(clip);
    const peaks = asset?.waveform;
    if (!peaks?.length || !asset) return [];
    const from = Math.floor((clip.inPoint / asset.duration) * peaks.length),
      to = Math.ceil(
        ((clip.inPoint + clip.duration * clip.speed) / asset.duration) *
          peaks.length,
      );
    return peaks.slice(from, to);
  }
  assetUrl(asset: MediaAsset): string {
    return this.library.url(asset);
  }
  async importFiles(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    await this.importMedia(files);
  }
  async importMedia(
    files: File[],
    place = false,
    trackId?: string,
    start?: number,
  ): Promise<void> {
    if (!this.operationAllowed() || !files.length) return;
    this.pause();
    this.busy.set(true);
    const additions: MediaAsset[] = [];
    const errors: string[] = [];
    try {
      for (const file of files) {
        this.status.set("Importing " + file.name);
        try {
          additions.push(await this.library.import(file));
        } catch (e) {
          errors.push(e instanceof Error ? e.message : String(e));
        }
      }
      if (this.destroyed) return;
    } finally {
      this.busy.set(false);
    }
    if (additions.length) {
      this.change((p) => ({ ...p, media: [...p.media, ...additions] }));
      this.selectedMedia.set(additions[0].id);
      this.showPanel("media");
      this.mediaVersion.update((n) => n + 1);
      if (place) {
        let cursor = start ?? this.playhead();
        for (const asset of additions) {
          const clip = this.placeAsset(asset, trackId, cursor);
          if (clip) cursor = clip.start + clip.duration;
        }
      }
      for (const asset of additions.filter((m) => m.hasAudio))
        void this.library
          .waveform(asset)
          .then((waveform) => {
            if (
              this.destroyed ||
              !this.project().media.some((m) => m.id === asset.id)
            )
              return;
            this.project.update((p) => ({
              ...p,
              media: p.media.map((m) =>
                m.id === asset.id ? { ...m, waveform } : m,
              ),
            }));
            this.mediaVersion.update((n) => n + 1);
            this.changed();
          })
          .catch((e) =>
            this.message.set(
              "Audio waveform unavailable: " +
                (e instanceof Error ? e.message : "unsupported audio"),
            ),
          );
    }
    this.message.set(
      errors.length
        ? errors.join("\n")
        : additions.length +
            " file" +
            (additions.length === 1 ? "" : "s") +
            " added to your media library.",
    );
  }
  private targetTrack(kind: ClipKind, preferred?: string): Track | undefined {
    const wants = kind === "audio" ? "audio" : "visual";
    return (
      this.project().tracks.find(
        (t) =>
          t.id === (preferred ?? this.selectedTrack()) &&
          t.kind === wants &&
          !t.locked,
      ) ?? this.project().tracks.find((t) => t.kind === wants && !t.locked)
    );
  }
  showPanel(name: "media" | "titles" | "projects" | "whiteboard"): void {
    if (this.penBoard()) {
      this.penBoard.set("");
      this.draw();
    }
    this.panel.set(name);
    if (this.tools) this.tools.nativeElement.scrollTop = 0;
  }
  focusBoard(c: Clip): void {
    this.select(c.id);
    this.showPanel("whiteboard");
    this.seek(c.start + c.duration * 0.75);
    const scroll = this.timelineScroll?.nativeElement;
    if (scroll) scroll.scrollLeft = Math.max(0, c.start * this.zoom() - 20);
  }
  async uploadBoards(
    event: Event,
    mode: "new" | "append" | "background",
  ): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || !this.operationAllowed()) return;
    const additions: MediaAsset[] = [];
    this.pause();
    this.busy.set(true);
    try {
      for (const file of files) {
        if (!file.type.startsWith("image/"))
          throw new Error("Choose images for the whiteboard.");
        additions.push(await this.library.import(file));
      }
    } catch (error) {
      this.notify(error);
      return;
    } finally {
      this.busy.set(false);
    }
    if (!this.destroyed) this.addBoards(additions, mode, additions);
  }
  addBoards(
    assets: MediaAsset[],
    mode: "new" | "append" | "background" = "new",
    additions: MediaAsset[] = [],
  ): void {
    if (!this.operationAllowed() || this.drag) return;
    const selected = this.selected();
    if (mode !== "new") {
      if (selected?.kind !== "whiteboard" || this.selectedLocked()) return;
      const ids = [...(selected.mediaIds ?? []), ...assets.map((a) => a.id)];
      const next =
        mode === "append"
          ? { ...selected, mediaId: ids[0], mediaIds: ids }
          : {
              ...selected,
              whiteboardBackgroundMediaId: assets[0].id,
              transparentBoard: false,
            };
      this.change((p) => ({
        ...p,
        media: [...p.media, ...additions],
        clips: p.clips.map((c) => (c.id === selected.id ? next : c)),
      }));
      this.focusBoard(next);
      return;
    }
    const track = this.targetTrack("whiteboard");
    if (!track || track.hidden) {
      this.message.set(
        "Select a visible, unlocked video track for your scenes.",
      );
      return;
    }
    let cursor = Math.max(
      this.playhead(),
      ...this.clipsFor(track.id).map((c) => c.start + c.duration),
    );
    const groups =
      this.groupImages() || !assets.length ? [assets] : assets.map((a) => [a]);
    const boards = groups.map((group) => {
      const board = newClip(
        "whiteboard",
        track.id,
        cursor,
        clamp(this.sceneSeconds(), 0.1, 3600),
      );
      if (selected?.kind === "whiteboard")
        Object.assign(board, boardAppearance(selected));
      board.name =
        group.length === 1
          ? group[0].name
          : group.length
            ? group.length + " images"
            : "Drawing";
      board.mediaIds = group.map((a) => a.id);
      board.mediaId = board.mediaIds[0];
      cursor += board.duration;
      return board;
    });
    this.change((p) => ({
      ...p,
      media: [...p.media, ...additions],
      clips: [...p.clips, ...boards],
    }));
    this.focusBoard(boards[0]);
    if (!assets.length) this.togglePen();
  }
  drawOverClip(c: Clip): void {
    if (!this.operationAllowed() || this.selectedLocked() || this.drag) return;
    const p = this.project();
    const index = p.tracks.findIndex((t) => t.id === c.trackId);
    if (index < 0 || p.tracks[index].hidden) {
      this.message.set("Show the source track before drawing over it.");
      return;
    }
    const available = p.tracks
      .slice(index + 1)
      .find(
        (t) =>
          t.kind === "visual" &&
          t.name !== "Titles" &&
          !t.hidden &&
          !t.locked &&
          !p.clips.some(
            (other) =>
              other.trackId === t.id &&
              other.start < c.start + c.duration &&
              other.start + other.duration > c.start,
          ),
      );
    const track =
      available ?? newTrack("Drawing " + (this.boards().length + 1));
    const board = newClip("whiteboard", track.id, c.start, c.duration);
    board.name = "Drawing over " + c.name;
    board.transparentBoard = true;
    this.change((project) => {
      if (!available) project.tracks.splice(index + 1, 0, track);
      project.clips.push(board);
      return project;
    });
    this.focusBoard(board);
    this.togglePen();
  }
  convertImage(): void {
    const clip = this.selected();
    if (clip?.kind !== "image" || !clip.mediaId || this.selectedLocked())
      return;
    const board: Clip = {
      ...clip,
      kind: "whiteboard",
      mediaIds: [clip.mediaId],
      inPoint: 0,
    };
    this.change((p) => ({
      ...p,
      clips: p.clips.map((c) => (c.id === board.id ? board : c)),
    }));
    this.focusBoard(board);
  }
  editBoardImages(index: number, direction: -1 | 0 | 1): void {
    const c = this.selected();
    if (c?.kind !== "whiteboard" || this.selectedLocked()) return;
    const ids = [...(c.mediaIds ?? [])];
    if (!ids[index] || !ids[index + direction]) return;
    const [item] = ids.splice(index, 1);
    if (direction) ids.splice(index + direction, 0, item);
    const next = {
      ...c,
      mediaIds: ids,
      mediaId: ids[0],
      name:
        ids.length > 1
          ? ids.length + " images"
          : (this.images().find((a) => a.id === ids[0])?.name ?? "Drawing"),
    };
    this.change((p) => ({
      ...p,
      clips: p.clips.map((x) => (x.id === c.id ? next : x)),
    }));
    this.seek(c.start + c.duration * 0.98);
  }
  setBoardTheme(id: string): void {
    const board = this.selected();
    if (board?.kind !== "whiteboard" || this.selectedLocked()) return;
    const style = whiteboardStyle(id);
    this.change((p) => ({
      ...p,
      clips: p.clips.map((c) =>
        c.id === board.id
          ? {
              ...c,
              whiteboardBackground: style.base,
              whiteboardPattern: style.pattern,
              whiteboardAccent: style.accent,
              whiteboardBackgroundMediaId: undefined,
              transparentBoard: false,
            }
          : c,
      ),
    }));
  }
  styleAllBoards(): void {
    const board = this.selected();
    if (board?.kind !== "whiteboard" || this.selectedLocked()) return;
    this.change((p) => ({
      ...p,
      clips: p.clips.map((c) =>
        c.kind === "whiteboard" &&
        !p.tracks.find((t) => t.id === c.trackId)?.locked
          ? { ...c, ...boardAppearance(board) }
          : c,
      ),
    }));
  }
  fitBoards(): void {
    const c = this.selected();
    if (c?.kind !== "whiteboard" || this.selectedLocked()) return;
    try {
      const clips = fitBoardsToAudio(this.project(), c.trackId);
      this.change((p) => ({ ...p, clips }));
      this.seek(0);
    } catch (error) {
      this.notify(error);
    }
  }
  togglePen(): void {
    const c = this.selected();
    if (c?.kind !== "whiteboard" || this.selectedLocked()) return;
    if (this.penBoard()) {
      this.seek(c.start + c.duration - 0.00001);
      return;
    }
    if (this.project().tracks.find((t) => t.id === c.trackId)?.hidden) {
      this.message.set("Show this track before drawing.");
      return;
    }
    this.seek(c.start + c.duration * 0.5);
    this.penBoard.set(c.id);
    this.draw();
  }
  private inkPoint(c: Clip, event: PointerEvent): [number, number] {
    const canvas = this.preview.nativeElement;
    const rect = canvas.getBoundingClientRect();
    return boardPoint(
      c,
      this.playhead(),
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
      canvas.width / canvas.height,
    );
  }
  previewClip(c: Clip): void {
    this.seek(c.start);
    void this.togglePlayback(c.start + c.duration);
  }
  addAsset(asset: MediaAsset): void {
    const track = this.targetTrack(asset.kind);
    if (!track) {
      this.message.set("Unlock a compatible track or add a new track.");
      return;
    }
    const end = Math.max(
      0,
      ...this.clipsFor(track.id).map((c) => c.start + c.duration),
    );
    this.placeAsset(asset, track.id, Math.max(this.playhead(), end));
  }
  private placeAsset(
    asset: MediaAsset,
    trackId?: string,
    start = this.playhead(),
  ): Clip | undefined {
    const track = this.targetTrack(asset.kind, trackId);
    if (!track) {
      this.message.set("Unlock a compatible track or add a new track.");
      return;
    }
    const c = newClip(asset.kind, track.id, start, asset.duration);
    c.mediaId = asset.id;
    c.name = asset.name;
    this.change((p) => ({ ...p, clips: [...p.clips, c] }));
    this.select(c.id);
    this.seek(c.start);
    return c;
  }
  removeMedia(asset: MediaAsset): void {
    if (
      this.project().clips.some(
        (c) =>
          c.mediaId === asset.id ||
          c.whiteboardBackgroundMediaId === asset.id ||
          c.mediaIds?.includes(asset.id),
      )
    ) {
      this.message.set(
        "Remove this media’s timeline clips before removing it from the library.",
      );
      return;
    }
    this.change((p) => ({
      ...p,
      media: p.media.filter((m) => m.id !== asset.id),
    }));
    if (this.selectedMedia() === asset.id) this.selectedMedia.set("");
  }
  addTitle(preset = "title"): void {
    const track =
      this.project().tracks.find((t) => t.name === "Titles" && !t.locked) ??
      this.targetTrack("text");
    if (!track) return;
    const c = newClip("text", track.id, this.playhead(), 4);
    const p = this.titlePresets.find((p) => p.id === preset)!;
    c.text = p.text;
    c.name = p.label;
    if (preset === "lower") {
      c.y = 78;
      c.x = 50;
      c.textAlign = "left";
      c.fontSize = 58;
      c.textBackground = "#202638";
      c.fadeIn = 0.3;
      c.fadeOut = 0.3;
      c.animation = "slide-up";
    }
    if (preset === "caption") {
      c.y = 86;
      c.fontSize = 48;
      c.textBackground = "#10141e";
      c.shadow = false;
      c.duration = 3;
    }
    if (preset === "chapter") {
      c.fontFamily = "Georgia";
      c.fontSize = 92;
      c.fadeIn = 0.5;
      c.fadeOut = 0.5;
    }
    this.change((p) => ({ ...p, clips: [...p.clips, c] }));
    this.select(c.id);
    this.showPanel("titles");
  }
  addShape(kind: "shape" | "color"): void {
    const track = this.targetTrack(kind);
    if (!track) return;
    const c = newClip(kind, track.id, this.playhead(), 5);
    c.color = kind === "shape" ? "#8e7bfa" : "#202638";
    if (kind === "shape") {
      c.shapeWidth = 55;
      c.shapeHeight = 25;
    }
    this.change((p) => ({ ...p, clips: [...p.clips, c] }));
    this.select(c.id);
  }
  addTrack(kind: Track["kind"]): void {
    const number =
      this.project().tracks.filter((t) => t.kind === kind).length + 1;
    const track = newTrack(
      (kind === "audio" ? "Audio " : "Video ") + number,
      kind,
    );
    this.change((p) => ({ ...p, tracks: [...p.tracks, track] }));
    this.selectedTrack.set(track.id);
  }
  trackToggle(track: Track, key: "hidden" | "muted" | "locked"): void {
    this.change((p) => ({
      ...p,
      tracks: p.tracks.map((t) =>
        t.id === track.id ? { ...t, [key]: !t[key] } : t,
      ),
    }));
  }
  moveTrack(track: Track, direction: number): void {
    const matching = this.project().tracks.filter((t) => t.kind === track.kind);
    const index = matching.findIndex((t) => t.id === track.id),
      other = matching[index + direction];
    if (!other) return;
    this.change((p) => {
      const tracks = [...p.tracks];
      const a = tracks.findIndex((t) => t.id === track.id),
        b = tracks.findIndex((t) => t.id === other.id);
      [tracks[a], tracks[b]] = [tracks[b], tracks[a]];
      return { ...p, tracks };
    });
  }
  deleteTrack(track: Track): void {
    if (this.clipsFor(track.id).length) {
      this.message.set("Move or remove the clips before deleting this track.");
      return;
    }
    if (
      this.project().tracks.filter((t) => t.kind === track.kind).length === 1
    ) {
      this.message.set("Keep at least one track of each type.");
      return;
    }
    this.change((p) => ({
      ...p,
      tracks: p.tracks.filter((t) => t.id !== track.id),
    }));
  }
  setSourceOut(clip: Clip, input: HTMLInputElement): void {
    const end = input.valueAsNumber;
    if (Number.isFinite(end) && end > clip.inPoint)
      this.updateClip("duration", roundTime((end - clip.inPoint) / clip.speed));
    input.value = String(
      roundTime(
        clip.inPoint +
          (this.selected()?.duration ?? clip.duration) * clip.speed,
      ),
    );
  }
  updateClip(key: keyof Clip, value: unknown): void {
    const c = this.selected();
    if (!c || this.selectedLocked()) return;
    const transformKeys = ["x", "y", "scale", "rotation", "opacity"];
    const numeric: Partial<Record<keyof Clip, [number, number]>> = {
      start: [0, 86400],
      duration: [1 / 60, 86400],
      revealDuration: [0, 86400],
      inPoint: [0, 86400],
      speed: [0.25, 4],
      x: [-200, 300],
      y: [-200, 300],
      scale: [0.05, 10],
      rotation: [-3600, 3600],
      opacity: [0, 1],
      brightness: [0, 3],
      contrast: [0, 3],
      saturation: [0, 3],
      blur: [0, 30],
      cropLeft: [0, 45],
      cropRight: [0, 45],
      cropTop: [0, 45],
      cropBottom: [0, 45],
      fadeIn: [0, c.duration],
      fadeOut: [0, c.duration],
      audioFadeIn: [0, c.duration],
      audioFadeOut: [0, c.duration],
      volume: [0, 2],
      pan: [-1, 1],
      fontSize: [8, 500],
      fontWeight: [100, 900],
      strokeWidth: [0, 30],
      shapeWidth: [1, 200],
      shapeHeight: [1, 200],
    };
    const range = numeric[key];
    if (range) value = clamp(Number(value), range[0], range[1]);
    const next = { ...c, [key]: value };
    if (key === "speed")
      next.duration = roundTime((c.duration * c.speed) / Number(value));
    const asset = this.selectedAsset();
    if (asset && ["video", "audio"].includes(c.kind)) {
      next.inPoint = clamp(
        next.inPoint,
        0,
        Math.max(0, asset.duration - (1 / 60) * next.speed),
      );
      next.duration = clamp(
        next.duration,
        1 / 60,
        (asset.duration - next.inPoint) / next.speed,
      );
    }
    if (transformKeys.includes(key) && c.keyframes.length) {
      const time = roundTime(clamp(this.playhead() - c.start, 0, c.duration));
      const current = transformAt(
        { ...c, animation: "none", fadeIn: 0, fadeOut: 0 },
        time,
      );
      const frame = { ...current, time, [key]: value } as Keyframe;
      next.keyframes = [
        ...c.keyframes.filter((k) => Math.abs(k.time - time) > 0.015),
        frame,
      ].sort((a, b) => a.time - b.time);
    }
    if (key === "text")
      next.name = String(value).split("\n")[0].slice(0, 60) || "Title";
    this.change(
      (p) => ({
        ...p,
        clips: p.clips.map((clip) => (clip.id === c.id ? next : clip)),
      }),
      c.id + ":" + key,
    );
  }
  setClipTrack(trackId: string): void {
    const c = this.selected(),
      track = this.project().tracks.find((t) => t.id === trackId);
    if (
      !c ||
      !track ||
      track.locked ||
      this.selectedLocked() ||
      (c.kind === "audio") !== (track.kind === "audio")
    )
      return;
    this.updateClip("trackId", trackId);
    this.selectedTrack.set(trackId);
  }
  split(): void {
    const selected = this.selection();
    const replacements = new Map<string, [Clip, Clip]>();
    for (const c of this.project().clips)
      if (
        (selected.length
          ? selected.includes(c.id)
          : isActive(c, this.playhead())) &&
        !this.project().tracks.find((t) => t.id === c.trackId)?.locked
      ) {
        const halves = splitClip(c, this.playhead());
        if (halves) replacements.set(c.id, halves);
      }
    if (!replacements.size) {
      this.message.set(
        "Place the playhead inside an unlocked clip to split it.",
      );
      return;
    }
    this.change((p) => ({
      ...p,
      clips: p.clips.flatMap((c) => replacements.get(c.id) ?? [c]),
    }));
    this.selection.set([...replacements.values()].map((pair) => pair[1].id));
  }
  duplicate(): void {
    const selected = this.project().clips.filter(
      (c) =>
        this.selection().includes(c.id) &&
        !this.project().tracks.find((t) => t.id === c.trackId)?.locked,
    );
    if (!selected.length) return;
    const min = Math.min(...selected.map((c) => c.start)),
      max = Math.max(...selected.map((c) => c.start + c.duration));
    const copies = selected.map((c) => ({
      ...structuredClone(c),
      id: uid(),
      start: roundTime(c.start + max - min),
    }));
    this.change((p) => ({ ...p, clips: [...p.clips, ...copies] }));
    this.selection.set(copies.map((c) => c.id));
  }
  remove(): void {
    const removed = this.project().clips.filter(
      (c) =>
        this.selection().includes(c.id) &&
        !this.project().tracks.find((t) => t.id === c.trackId)?.locked,
    );
    if (!removed.length) return;
    const ids = new Set(removed.map((c) => c.id));
    this.change((p) => ({
      ...p,
      clips: p.clips
        .filter((c) => !ids.has(c.id))
        .map((c) => {
          if (
            !this.ripple() ||
            p.tracks.find((t) => t.id === c.trackId)?.locked
          )
            return c;
          const intervals = removed
            .filter(
              (r) => r.trackId === c.trackId && r.start + r.duration <= c.start,
            )
            .map((r) => [r.start, r.start + r.duration])
            .sort((a, b) => a[0] - b[0]);
          let shift = 0,
            lastEnd = -1;
          for (const [start, end] of intervals) {
            shift += Math.max(0, end - Math.max(start, lastEnd));
            lastEnd = Math.max(lastEnd, end);
          }
          return { ...c, start: roundTime(Math.max(0, c.start - shift)) };
        }),
    }));
    this.selection.set([]);
  }
  copy(): void {
    this.clipboard = structuredClone(
      this.project().clips.filter((c) => this.selection().includes(c.id)),
    );
    if (this.clipboard.length)
      this.message.set("Clips copied. Paste at the playhead.");
  }
  paste(): void {
    if (!this.clipboard.length) return;
    const offset =
      this.playhead() - Math.min(...this.clipboard.map((c) => c.start));
    const copies = this.clipboard
      .filter((c) =>
        this.project().tracks.some((t) => t.id === c.trackId && !t.locked),
      )
      .map((c) => ({
        ...structuredClone(c),
        id: uid(),
        start: roundTime(c.start + offset),
      }));
    this.change((p) => ({ ...p, clips: [...p.clips, ...copies] }));
    this.selection.set(copies.map((c) => c.id));
  }
  closeGaps(): void {
    const track = this.project().tracks.find(
      (t) => t.id === this.selectedTrack(),
    );
    if (!track || track.locked) return;
    this.change((p) => ({ ...p, clips: closeTrackGaps(p.clips, track.id) }));
  }
  dissolve(): void {
    const c = this.selected();
    if (!c || this.selectedLocked()) return;
    const clips = dissolveClips(this.project().clips, c.id);
    if (!clips) {
      this.message.set(
        "Add a following clip on the same track to create a dissolve.",
      );
      return;
    }
    this.change((p) => ({ ...p, clips }));
    this.message.set("Created an overlapping cross dissolve.");
  }
  extractAudio(): void {
    const c = this.selected(),
      asset = this.selectedAsset();
    if (!c || c.kind !== "video" || !asset?.hasAudio || this.selectedLocked())
      return;
    const track = this.targetTrack("audio");
    if (!track) return;
    const copy = {
      ...structuredClone(c),
      id: uid(),
      kind: "audio" as const,
      trackId: track.id,
      name: c.name + " · audio",
    };
    this.change((p) => ({
      ...p,
      clips: [
        ...p.clips.map((x) => (x.id === c.id ? { ...x, muted: true } : x)),
        copy,
      ],
    }));
    this.select(copy.id);
  }
  addKeyframe(): void {
    const c = this.selected();
    if (!c || this.selectedLocked()) return;
    const time = roundTime(clamp(this.playhead() - c.start, 0, c.duration));
    const frame = {
      time,
      ...transformAt({ ...c, animation: "none", fadeIn: 0, fadeOut: 0 }, time),
    };
    this.change((p) => ({
      ...p,
      clips: p.clips.map((x) =>
        x.id === c.id
          ? {
              ...x,
              keyframes: [
                ...x.keyframes.filter((k) => Math.abs(k.time - time) > 0.015),
                frame,
              ].sort((a, b) => a.time - b.time),
            }
          : x,
      ),
    }));
  }
  removeKeyframe(time: number): void {
    const c = this.selected();
    if (!c || this.selectedLocked()) return;
    this.change((p) => ({
      ...p,
      clips: p.clips.map((x) =>
        x.id === c.id
          ? { ...x, keyframes: x.keyframes.filter((k) => k.time !== time) }
          : x,
      ),
    }));
  }
  applyLook(look: string): void {
    const c = this.selected();
    if (!c || this.selectedLocked()) return;
    const preset =
      look === "mono"
        ? { saturation: 0, contrast: 1.15, brightness: 1 }
        : look === "vivid"
          ? { saturation: 1.45, contrast: 1.1, brightness: 1.04 }
          : look === "soft"
            ? { saturation: 0.8, contrast: 0.88, brightness: 1.08 }
            : { saturation: 1, contrast: 1, brightness: 1 };
    this.change((p) => ({
      ...p,
      clips: p.clips.map((x) => (x.id === c.id ? { ...x, ...preset } : x)),
    }));
  }
  updateSettings(key: "fps" | "background", value: unknown): void {
    this.change((p) => ({
      ...p,
      settings: {
        ...p.settings,
        [key]: key === "fps" ? clamp(Number(value), 1, 60) : value,
      },
    }));
  }
  setAspect(value: string): void {
    const [w, h] = value.split("x").map(Number);
    if (!w || !h) return;
    this.change((p) => ({
      ...p,
      settings: { ...p.settings, width: w, height: h },
    }));
  }
  addMarker(): void {
    const marker = {
      id: uid(),
      time: roundTime(this.playhead()),
      label: "Marker " + (this.project().markers.length + 1),
    };
    this.change((p) => ({
      ...p,
      markers: [...p.markers, marker].sort((a, b) => a.time - b.time),
    }));
  }
  removeMarker(id: string): void {
    this.change((p) => ({
      ...p,
      markers: p.markers.filter((m) => m.id !== id),
    }));
  }
  renameMarker(id: string, name: string): void {
    this.change(
      (p) => ({
        ...p,
        markers: p.markers.map((m) =>
          m.id === id ? { ...m, label: name.slice(0, 100) } : m,
        ),
      }),
      "marker:" + id,
    );
  }
  seek(time: number | string): void {
    this.penBoard.set("");
    this.pause();
    this.playhead.set(clamp(Number(time), 0, this.duration()));
    this.draw();
  }
  frameStep(direction: number): void {
    this.seek(this.playhead() + direction / this.project().settings.fps);
  }
  async togglePlayback(end?: number): Promise<void> {
    if (this.penBoard()) {
      const board = this.selected();
      this.penBoard.set("");
      if (board?.kind === "whiteboard") this.seek(board.start);
    }
    if (this.playing()) {
      this.pause();
      return;
    }
    if (!this.duration() || this.exporting() || this.busy()) return;
    if (this.playhead() >= this.duration() - 0.001) this.playhead.set(0);
    const token = ++this.playToken;
    const from = this.playhead();
    this.previewEnd = end;
    try {
      await this.library.prepare(this.project());
      if (token !== this.playToken || this.destroyed) return;
      const context = new AudioContext();
      this.audioContext = context;
      await context.suspend();
      const sounds = await scheduleAudio(
        this.project(),
        this.library,
        context,
        context.destination,
        from,
        end ?? this.duration(),
        context.currentTime,
      );
      if (token !== this.playToken || this.destroyed) {
        for (const sound of sounds)
          try {
            sound.source.stop();
          } catch {}
        if (context.state !== "closed") await context.close();
        return;
      }
      this.sounds = sounds;
      await context.resume();
      if (token !== this.playToken || this.destroyed) return;
      this.playing.set(true);
      this.playbackOrigin = performance.now() - from * 1000;
      this.tick();
    } catch (error) {
      if (token !== this.playToken) return;
      this.pause();
      this.notify(error);
    }
  }
  pause(): void {
    this.playToken++;
    this.playing.set(false);
    cancelAnimationFrame(this.frame);
    this.library.pauseVideos();
    for (const sound of this.sounds)
      try {
        sound.source.stop();
      } catch {}
    this.sounds = [];
    const context = this.audioContext;
    this.audioContext = undefined;
    if (context && context.state !== "closed")
      void context.close().catch(() => undefined);
  }
  private tick = (): void => {
    if (!this.playing()) return;
    const stop = this.previewEnd ?? this.duration();
    const time = Math.min(
      stop,
      (performance.now() - this.playbackOrigin) / 1000,
    );
    this.playhead.set(
      this.previewEnd !== undefined && time >= stop
        ? Math.max(0, stop - 0.00001)
        : time,
    );
    this.draw();
    if (time >= stop) {
      this.pause();
      if (this.loop() && this.previewEnd === undefined) {
        this.playhead.set(0);
        void this.togglePlayback();
      }
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };
  draw(): void {
    const canvas = this.preview?.nativeElement;
    if (!canvas || this.destroyed) return;
    let p = this.project();
    const selected = this.selected();
    if (
      this.penBoard() &&
      (!selected ||
        selected.kind !== "whiteboard" ||
        selected.id !== this.penBoard() ||
        this.selectedLocked() ||
        p.tracks.some((t) => t.id === selected.trackId && t.hidden) ||
        !isActive(selected, this.playhead()))
    )
      this.penBoard.set("");
    const ink = this.ink;
    if (ink)
      p = {
        ...p,
        clips: p.clips.map((c) =>
          c.id === ink.id
            ? { ...c, boardInk: [...(c.boardInk ?? []), ink.stroke] }
            : c,
        ),
      };
    if (canvas.width !== p.settings.width) canvas.width = p.settings.width;
    if (canvas.height !== p.settings.height) canvas.height = p.settings.height;
    this.compositor.draw(
      p,
      Math.min(this.playhead(), Math.max(0, this.duration() - 0.00001)),
      canvas,
      liveSources(this.library, this.playhead(), this.playing()),
      this.penBoard(),
    );
    const active = new Set(
      p.clips
        .filter(
          (c) =>
            c.kind === "video" &&
            isActive(c, this.playhead()) &&
            p.tracks.some((t) => t.id === c.trackId && !t.hidden),
        )
        .map((c) => c.id),
    );
    this.library.pauseVideos(active);
  }
  private snap(value: number, exclude: string[] = [], duration = 0): number {
    if (!this.snapping()) return Math.max(0, roundTime(value));
    const candidates = [
      0,
      this.playhead(),
      ...this.project().markers.map((m) => m.time),
      ...this.project()
        .clips.filter((c) => !exclude.includes(c.id))
        .flatMap((c) => [c.start, c.start + c.duration]),
    ];
    const first = snapTime(value, candidates, 8 / this.zoom());
    const end =
      snapTime(value + duration, candidates, 8 / this.zoom()) - duration;
    return Math.max(
      0,
      roundTime(Math.abs(first - value) <= Math.abs(end - value) ? first : end),
    );
  }
  beginClipDrag(
    event: PointerEvent,
    clip: Clip,
    edge: "move" | "left" | "right" = "move",
  ): void {
    if (event.button !== 0 || !this.operationAllowed()) return;
    event.stopPropagation();
    event.preventDefault();
    const track = this.project().tracks.find((t) => t.id === clip.trackId);
    if (track?.locked) {
      this.select(clip.id);
      return;
    }
    if (event.shiftKey && edge === "move") {
      this.select(clip.id, true);
      return;
    }
    if (!this.selection().includes(clip.id) || edge !== "move")
      this.select(clip.id);
    this.pause();
    const clips =
      edge === "move"
        ? this.project().clips.filter(
            (c) =>
              this.selection().includes(c.id) &&
              !this.project().tracks.find((t) => t.id === c.trackId)?.locked,
          )
        : [clip];
    this.drag = {
      type: "clip",
      before: this.snapshot(),
      clips: structuredClone(clips),
      x: event.clientX,
      y: event.clientY,
      scroll: this.timelineScroll?.nativeElement.scrollLeft ?? 0,
      edge,
      changed: false,
    };
  }
  beginCanvasDrag(event: PointerEvent): void {
    const c = this.selected();
    if (
      !c ||
      !isActive(c, this.playhead()) ||
      this.selectedLocked() ||
      !this.operationAllowed() ||
      event.button !== 0
    )
      return;
    event.preventDefault();
    this.pause();
    if (this.penBoard() === c.id) {
      if (this.ink) return;
      this.preview.nativeElement.setPointerCapture(event.pointerId);
      this.ink = {
        id: c.id,
        pointer: event.pointerId,
        stroke: {
          color: this.penColor(),
          width: this.penWidth(),
          points: [this.inkPoint(c, event)],
        },
      };
      this.draw();
      return;
    }
    this.drag = {
      type: "canvas",
      before: this.snapshot(),
      clips: [structuredClone(c)],
      x: event.clientX,
      y: event.clientY,
      scroll: 0,
      edge: "move",
      changed: false,
    };
  }
  @HostListener("window:pointermove", ["$event"]) movePointer(
    event: PointerEvent,
  ): void {
    const ink = this.ink;
    const board = this.selected();
    if (ink && ink.pointer === event.pointerId && board?.id === ink.id) {
      const point = this.inkPoint(board, event);
      const points = ink.stroke.points;
      const last = points[points.length - 1];
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) > 0.0005) {
        points.push(point);
        this.draw();
      }
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y;
    if (!drag.changed && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.changed = true;
    let changes: Clip[] = [];
    if (drag.type === "canvas") {
      const rect = this.preview.nativeElement.getBoundingClientRect();
      const c = drag.clips[0];
      let next = {
        ...c,
        x: clamp(c.x + (dx / rect.width) * 100, -200, 300),
        y: clamp(c.y + (dy / rect.height) * 100, -200, 300),
      };
      if (c.keyframes.length) {
        const time = roundTime(clamp(this.playhead() - c.start, 0, c.duration)),
          t = transformAt(
            { ...c, animation: "none", fadeIn: 0, fadeOut: 0 },
            time,
          );
        next = {
          ...next,
          keyframes: [
            ...c.keyframes.filter((k) => Math.abs(k.time - time) > 0.015),
            {
              ...t,
              time,
              x: t.x + (dx / rect.width) * 100,
              y: t.y + (dy / rect.height) * 100,
            },
          ].sort((a, b) => a.time - b.time),
        };
      }
      changes = [next];
    } else {
      const scroll = this.timelineScroll?.nativeElement;
      const rect = scroll?.getBoundingClientRect();
      if (scroll && rect) {
        if (event.clientX > rect.right - 28) scroll.scrollLeft += 12;
        else if (event.clientX < rect.left + 150) scroll.scrollLeft -= 12;
      }
      const delta =
        (dx + (scroll?.scrollLeft ?? 0) - drag.scroll) / this.zoom();
      const first = drag.clips[0];
      if (drag.edge === "move") {
        const min = Math.min(...drag.clips.map((c) => c.start));
        const start = this.snap(
          Math.max(first.start - min, first.start + delta),
          drag.clips.map((c) => c.id),
          first.duration,
        );
        const actual = Math.max(-min, start - first.start);
        const lane = (
          document.elementFromPoint(
            event.clientX,
            event.clientY,
          ) as HTMLElement | null
        )?.closest<HTMLElement>("[data-track-id]");
        const target = this.project().tracks.find(
          (t) => t.id === lane?.dataset["trackId"],
        );
        changes = drag.clips.map((c) => ({
          ...c,
          start: roundTime(c.start + actual),
          trackId:
            drag.clips.length === 1 &&
            target &&
            !target.locked &&
            (c.kind === "audio") === (target.kind === "audio")
              ? target.id
              : c.trackId,
        }));
      } else {
        const position =
          drag.edge === "left"
            ? first.start + delta
            : first.start + first.duration + delta;
        const snapped = this.snap(position, [first.id]);
        const amount =
          snapped -
          (drag.edge === "left" ? first.start : first.start + first.duration);
        const asset = this.project().media.find((m) => m.id === first.mediaId);
        changes = [
          trimClip(
            first,
            drag.edge,
            amount,
            ["audio", "video"].includes(first.kind)
              ? asset?.duration
              : undefined,
          ),
        ];
      }
    }
    this.project.set({
      ...drag.before,
      clips: drag.before.clips.map(
        (c) => changes.find((x) => x.id === c.id) ?? c,
      ),
    });
    this.draw();
  }
  @HostListener("window:pointerup", ["$event"]) finishDrag(
    event: PointerEvent,
  ): void {
    const ink = this.ink;
    if (ink && ink.pointer === event.pointerId) {
      this.ink = undefined;
      const board = this.selected();
      if (
        board?.id === ink.id &&
        this.penBoard() === ink.id &&
        !this.selectedLocked()
      )
        this.change((p) => ({
          ...p,
          clips: p.clips.map((c) =>
            c.id === ink.id
              ? { ...c, boardInk: [...(c.boardInk ?? []), ink.stroke] }
              : c,
          ),
        }));
      else this.draw();
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    this.drag = undefined;
    if (drag.changed) {
      this.undoStack.push(drag.before);
      if (this.undoStack.length > 70) this.undoStack.shift();
      this.redoStack = [];
      this.lastEditKey = "";
      this.historyVersion.update((n) => n + 1);
      this.changed();
    }
  }
  @HostListener("window:pointercancel") cancelDrag(): void {
    if (this.ink) {
      this.ink = undefined;
      this.draw();
    }
    if (this.drag) {
      this.project.set(this.drag.before);
      this.drag = undefined;
      this.draw();
    }
  }
  laneSeek(event: PointerEvent, track: Track): void {
    if ((event.target as HTMLElement).closest(".timeline-clip")) return;
    this.selectedTrack.set(track.id);
    this.selection.set([]);
    this.seek(this.laneTime(event));
  }
  rulerSeek(event: PointerEvent): void {
    this.seek(this.laneTime(event));
  }
  private laneTime(event: {
    clientX: number;
    currentTarget: EventTarget | null;
  }): number {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.max(0, (event.clientX - rect.left) / this.zoom());
  }
  dragMedia(event: DragEvent, asset: MediaAsset): void {
    event.dataTransfer?.setData("application/x-indica-media", asset.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
  }
  allowDrop(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }
  async dropOnTrack(event: DragEvent, track: Track): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (track.locked || !this.operationAllowed()) return;
    const start = this.snap(this.laneTime(event));
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length) {
      await this.importMedia(files, true, track.id, start);
      return;
    }
    const id = event.dataTransfer?.getData("application/x-indica-media");
    const asset = this.project().media.find((m) => m.id === id);
    if (asset && (asset.kind === "audio") === (track.kind === "audio"))
      this.placeAsset(asset, track.id, start);
    else
      this.message.set(
        "Drop video or images onto a video track; audio onto an audio track.",
      );
  }
  async dropFiles(event: DragEvent): Promise<void> {
    event.preventDefault();
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length) await this.importMedia(files);
  }
  zoomToFit(): void {
    const width =
      (this.timelineScroll?.nativeElement.clientWidth ?? 1000) - 150;
    this.zoom.set(clamp(width / Math.max(10, this.duration() + 2), 12, 180));
  }
  async importCaptions(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement,
      file = input.files?.[0];
    input.value = "";
    if (!file || !this.operationAllowed()) return;
    try {
      const subtitles = parseSubtitles(await file.text());
      if (!subtitles.length)
        throw new Error("No readable SRT or VTT captions found.");
      let track = this.project().tracks.find(
        (t) => t.name === "Subtitles" && !t.locked,
      );
      const isNew = !track;
      track ??= newTrack("Subtitles");
      const clips = subtitles.map((s) => ({
        ...newClip("text", track!.id, s.start, s.end - s.start),
        name: s.text.slice(0, 60),
        text: s.text,
        y: 86,
        fontSize: 48,
        textBackground: "#10141e",
        shadow: false,
      }));
      this.change((p) => ({
        ...p,
        tracks: isNew ? [...p.tracks, track!] : p.tracks,
        clips: [...p.clips, ...clips],
      }));
      this.message.set(subtitles.length + " captions imported.");
    } catch (e) {
      this.notify(e);
    }
  }
  exportCaptions(): void {
    if (!this.project().clips.some((c) => c.kind === "text")) {
      this.message.set("Add captions or titles first.");
      return;
    }
    download(
      new Blob([subtitlesToSrt(this.project().clips)], { type: "text/plain" }),
      filename(this.project().name) + ".srt",
    );
  }
  snapshotFrame(): void {
    this.preview.nativeElement.toBlob((blob) => {
      if (blob)
        download(
          blob,
          filename(this.project().name) +
            "-" +
            this.playhead().toFixed(2) +
            ".png",
        );
    }, "image/png");
  }
  openExport(clip?: Clip): void {
    this.pause();
    this.penBoard.set("");
    this.draw();
    this.exportStart.set(clip?.start ?? 0);
    this.exportEnd.set(clip ? clip.start + clip.duration : this.duration());
    this.exportOpen.set(true);
  }
  async exportVideo(): Promise<void> {
    if (!this.operationAllowed() || !this.duration()) return;
    this.pause();
    const start = clamp(this.exportStart(), 0, this.duration()),
      end = clamp(this.exportEnd(), 0, this.duration());
    if (end <= start) {
      this.message.set("Set an export end after the start.");
      return;
    }
    this.exporting.set(true);
    this.exportProgress.set(0);
    this.exportController = new AbortController();
    try {
      const blob = await renderVideo(
        this.snapshot(),
        this.library,
        this.compositor,
        {
          format: this.exportFormat(),
          mode: this.exportMode(),
          start,
          end,
          bitrate: Number(this.exportQuality()),
        },
        this.exportController.signal,
        (p) => {
          this.exportProgress.set(p.fraction);
          this.exportStage.set(p.stage);
        },
      );
      download(blob, filename(this.project().name) + "." + this.exportFormat());
      this.message.set("Video exported. Your media stayed on this device.");
      this.exportOpen.set(false);
    } catch (error) {
      this.message.set(
        error instanceof DOMException && error.name === "AbortError"
          ? "Export cancelled."
          : error instanceof Error
            ? error.message
            : "Could not export this project.",
      );
    } finally {
      this.exporting.set(false);
      this.exportController = undefined;
      this.library.pauseVideos();
      this.draw();
    }
  }
  cancelExport(): void {
    this.exportController?.abort();
  }
  async backup(): Promise<void> {
    if (!this.operationAllowed()) return;
    this.busy.set(true);
    const backupRevision = this.revision;
    try {
      download(
        await encodeProject(this.snapshot()),
        filename(this.project().name) + ".ivideo",
      );
      this.backedUpRevision = backupRevision;
      this.message.set("Project backup downloaded with all source media.");
    } catch (e) {
      this.notify(e);
    } finally {
      this.busy.set(false);
    }
  }
  async restoreBackup(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement,
      file = input.files?.[0];
    input.value = "";
    if (
      !file ||
      !this.operationAllowed() ||
      (this.dirty &&
        this.backedUpRevision !== this.revision &&
        !(await this.persist()))
    )
      return;
    this.busy.set(true);
    try {
      const project = await decodeProject(file);
      this.adopt(project);
      await this.persist();
      this.message.set("Project restored as a new local copy.");
    } catch (e) {
      this.notify(e);
    } finally {
      this.busy.set(false);
    }
  }
  async openProjects(): Promise<void> {
    this.showPanel("projects");
    try {
      this.projects.set(await this.store.list());
      this.legacyProjects.set(await this.legacyStore.list());
    } catch (e) {
      this.notify(e);
    }
    void this.updateStorage();
  }
  private async updateStorage(): Promise<void> {
    try {
      const estimate = await navigator.storage?.estimate();
      if (estimate?.usage !== undefined)
        this.storageBytes.set(
          this.bytes(estimate.usage) +
            (estimate.quota ? " of " + this.bytes(estimate.quota) : ""),
        );
    } catch {}
  }
  bytes(value: number): string {
    return value >= 1024 * 1024 * 1024
      ? (value / 1024 / 1024 / 1024).toFixed(1) + " GB"
      : value >= 1024 * 1024
        ? (value / 1024 / 1024).toFixed(1) + " MB"
        : Math.round(value / 1024) + " KB";
  }
  async importWhiteboard(saved: SavedProject): Promise<void> {
    if (
      !this.operationAllowed() ||
      (this.dirty &&
        this.backedUpRevision !== this.revision &&
        !(await this.persist()))
    )
      return;
    this.pause();
    this.busy.set(true);
    const p = emptyProject(saved.name + " · editor");
    try {
      const library = new MediaLibrary(() => undefined);
      let cursor = 0;
      const map = new Map<string, string>();
      const importBlob = async (blob: Blob, name: string, oldId?: string) => {
        if (oldId && map.has(oldId)) return map.get(oldId)!;
        const asset = await library.import(
          new File([blob], name, { type: blob.type }),
        );
        p.media.push(asset);
        if (oldId) map.set(oldId, asset.id);
        return asset.id;
      };
      try {
        const style = whiteboardStyle(saved.background?.id);
        const backgroundId = saved.background?.blob
          ? await importBlob(
              saved.background.blob,
              saved.background.name || "Canvas background.png",
            )
          : undefined;
        for (const scene of saved.scenes) {
          if (scene.kind === "video" && scene.videoBlob) {
            const id = await importBlob(scene.videoBlob, scene.name);
            const asset = p.media.find((m) => m.id === id)!;
            const c = newClip(
              "video",
              p.tracks[0].id,
              cursor,
              Math.min(scene.duration || asset.duration, asset.duration),
            );
            c.name = scene.name;
            c.mediaId = id;
            p.clips.push(c);
            cursor += c.duration;
          } else {
            const assets =
              scene.assets ??
              (scene.blob
                ? [{ id: uid(), name: scene.name, blob: scene.blob }]
                : []);
            if (!assets.length) continue;
            const ids: string[] = [];
            for (const a of assets)
              ids.push(await importBlob(a.blob, a.name, a.id));
            const c = newClip(
              "whiteboard",
              p.tracks[0].id,
              cursor,
              scene.duration || 4,
            );
            c.name = scene.name;
            c.mediaIds = ids;
            c.whiteboardBackground = style.base;
            c.whiteboardAccent = style.accent;
            c.whiteboardPattern = style.pattern;
            c.whiteboardBackgroundMediaId = backgroundId;
            p.clips.push(c);
            cursor += c.duration;
          }
        }
        let audioAt = 0;
        for (const a of saved.audioTracks ??
          (saved.audioBlob
            ? [
                {
                  id: uid(),
                  name: saved.audioName ?? "Narration",
                  blob: saved.audioBlob,
                  duration: 0,
                },
              ]
            : [])) {
          const id = await importBlob(a.blob, a.name, a.id);
          const asset = p.media.find((m) => m.id === id)!;
          const c = newClip("audio", p.tracks[3].id, audioAt, asset.duration);
          c.name = a.name;
          c.mediaId = id;
          p.clips.push(c);
          audioAt += c.duration;
        }
      } finally {
        library.dispose();
      }
      this.adopt(p);
      await this.persist();
      const first = this.boards()[0];
      if (first) this.focusBoard(first);
      else this.showPanel("media");
      this.message.set(
        "Whiteboard scenes imported as an editable copy. Your original is unchanged.",
      );
    } catch (e) {
      this.notify(e);
    } finally {
      this.busy.set(false);
    }
  }
  async startCapture(kind: "microphone" | "screen" | "camera"): Promise<void> {
    if (!this.operationAllowed()) return;
    if (!navigator.mediaDevices || typeof MediaRecorder === "undefined") {
      this.message.set("Recording is unavailable in this browser.");
      return;
    }
    this.pause();
    this.capturePending.set(true);
    this.captureAt = this.playhead();
    try {
      let stream: MediaStream;
      if (kind === "microphone") {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.captureStreams.push(stream);
      } else if (kind === "camera") {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: this.includeMicrophone(),
        });
        this.captureStreams.push(stream);
      } else {
        if (!navigator.mediaDevices.getDisplayMedia)
          throw new Error("Screen recording is unavailable in this browser.");
        const display = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 },
          audio: true,
        });
        this.captureStreams.push(display);
        const audioStreams = [display];
        if (this.includeMicrophone()) {
          const mic = await navigator.mediaDevices.getUserMedia({
            audio: true,
          });
          this.captureStreams.push(mic);
          audioStreams.push(mic);
        }
        const tracks: MediaStreamTrack[] = [...display.getVideoTracks()];
        if (audioStreams.some((s) => s.getAudioTracks().length)) {
          const ctx = new AudioContext();
          this.captureContext = ctx;
          const dest = ctx.createMediaStreamDestination();
          for (const s of audioStreams)
            if (s.getAudioTracks().length)
              ctx.createMediaStreamSource(s).connect(dest);
          tracks.push(...dest.stream.getAudioTracks());
          await ctx.resume();
        }
        stream = new MediaStream(tracks);
        this.captureStreams.push(stream);
        display.getVideoTracks()[0].onended = () => this.stopCapture();
      }
      const types =
        kind === "microphone"
          ? ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"]
          : [
              "video/webm;codecs=vp9,opus",
              "video/webm;codecs=vp8,opus",
              "video/webm",
              "video/mp4",
            ];
      const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType } : undefined,
      );
      this.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onerror = () => {
        this.message.set("Recording failed.");
        this.stopCapture();
      };
      recorder.onstop = async () => {
        const type = recorder.mimeType || chunks[0]?.type || "video/webm";
        const blob = new Blob(chunks, { type });
        const at = this.captureAt;
        this.releaseCapture();
        this.recording.set(null);
        if (blob.size && !this.destroyed) {
          const ext = type.includes("mp4") ? "mp4" : "webm";
          await this.importMedia(
            [
              new File(
                [blob],
                (kind === "microphone"
                  ? "Narration"
                  : kind === "camera"
                    ? "Camera"
                    : "Screen") +
                  " " +
                  new Date().toISOString().replace(/[:.]/g, "-") +
                  "." +
                  ext,
                { type },
              ),
            ],
            true,
            undefined,
            at,
          );
        }
      };
      this.captureStarted = performance.now();
      this.recordingSeconds.set(0);
      this.recording.set(kind);
      recorder.start(250);
      this.recordTimer = setInterval(
        () =>
          this.recordingSeconds.set(
            (performance.now() - this.captureStarted) / 1000,
          ),
        200,
      );
    } catch (error) {
      this.releaseCapture();
      this.recording.set(null);
      this.message.set(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Recording permission was not granted."
          : error instanceof Error
            ? error.message
            : "Could not start recording.",
      );
    } finally {
      this.capturePending.set(false);
    }
  }
  stopCapture(): void {
    if (this.recorder && this.recorder.state !== "inactive")
      this.recorder.stop();
  }
  private releaseCapture(): void {
    clearInterval(this.recordTimer);
    for (const stream of this.captureStreams)
      stream.getTracks().forEach((t) => t.stop());
    this.captureStreams = [];
    if (this.captureContext && this.captureContext.state !== "closed")
      void this.captureContext.close();
    this.captureContext = undefined;
    this.recorder = undefined;
  }
  @HostListener("window:keydown", ["$event"]) keyboard(
    event: KeyboardEvent,
  ): void {
    const el = event.target as HTMLElement;
    if (event.key === "Escape" && this.helpOpen()) {
      this.helpOpen.set(false);
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && this.exportOpen() && !this.exporting()) {
      this.exportOpen.set(false);
      event.preventDefault();
      return;
    }
    if (
      el.closest('input,textarea,select,[contenteditable="true"]') ||
      this.exportOpen() ||
      this.helpOpen() ||
      !this.operationAllowed()
    )
      return;
    const mod = event.ctrlKey || event.metaKey,
      key = event.key.toLowerCase();
    if (mod && key === "z") {
      event.preventDefault();
      event.shiftKey ? this.redo() : this.undo();
    } else if (mod && key === "y") {
      event.preventDefault();
      this.redo();
    } else if (mod && key === "c") {
      event.preventDefault();
      this.copy();
    } else if (mod && key === "v") {
      event.preventDefault();
      this.paste();
    } else if (mod && key === "d") {
      event.preventDefault();
      this.duplicate();
    } else if (mod && key === "a") {
      event.preventDefault();
      this.selection.set(this.project().clips.map((c) => c.id));
    } else if (key === " ") {
      event.preventDefault();
      void this.togglePlayback();
    } else if (key === "s" && !mod) {
      event.preventDefault();
      this.split();
    } else if (key === "delete" || key === "backspace") {
      event.preventDefault();
      this.remove();
    } else if (key === "arrowleft" || key === "arrowright") {
      event.preventDefault();
      const d = key === "arrowleft" ? -1 : 1;
      this.seek(
        this.playhead() +
          d * (event.shiftKey ? 1 : 1 / this.project().settings.fps),
      );
    } else if (key === "home") {
      event.preventDefault();
      this.seek(0);
    } else if (key === "end") {
      event.preventDefault();
      this.seek(this.duration());
    } else if (key === "m") {
      event.preventDefault();
      this.addMarker();
    } else if (key === "escape") {
      this.selection.set([]);
      this.cancelDrag();
      this.draw();
    }
  }
}
