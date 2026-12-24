import {
  Clip,
  EditorProject,
  MediaAsset,
  clamp,
  isActive,
  transformAt,
} from "./model";
export interface FrameSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}
export type SourceProvider = (
  clip: Clip,
  asset: MediaAsset,
) => FrameSource | undefined;
export class Compositor {
  private hand = new Image();
  constructor(redraw: () => void) {
    this.hand.onload = redraw;
    this.hand.src = "assets/whiteboard/hand-pencil-v2.png";
  }
  async ready(): Promise<void> {
    try {
      await this.hand.decode();
    } catch {
      /* Existing media can still render without the optional hand overlay. */
    }
    await document.fonts.ready;
  }
  draw(
    project: EditorProject,
    time: number,
    canvas: HTMLCanvasElement,
    source: SourceProvider,
    drawingBoardId?: string,
  ): void {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width,
      h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = project.settings.background;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    for (const track of project.tracks) {
      if (track.hidden || track.kind === "audio") continue;
      for (const clip of project.clips
        .filter(
          (c) =>
            c.trackId === track.id && c.kind !== "audio" && isActive(c, time),
        )
        .sort((a, b) => a.start - b.start)) {
        const local = time - clip.start;
        const t = transformAt(clip, local);
        ctx.save();
        ctx.globalAlpha = clamp(t.opacity, 0, 1);
        ctx.translate((t.x * w) / 100, (t.y * h) / 100);
        ctx.rotate((t.rotation * Math.PI) / 180);
        ctx.scale(
          t.scale * (clip.flipX ? -1 : 1),
          t.scale * (clip.flipY ? -1 : 1),
        );
        const unit = w / project.settings.width;
        if (
          clip.brightness !== 1 ||
          clip.contrast !== 1 ||
          clip.saturation !== 1 ||
          clip.blur
        )
          ctx.filter =
            "brightness(" +
            clip.brightness +
            ") contrast(" +
            clip.contrast +
            ") saturate(" +
            clip.saturation +
            ") blur(" +
            clip.blur * unit +
            "px)";
        if (clip.kind === "text") this.text(ctx, clip, w, h, unit);
        else if (clip.kind === "shape") this.shape(ctx, clip, w, h, unit);
        else if (clip.kind === "color") {
          ctx.fillStyle = clip.color;
          ctx.fillRect(-w / 2, -h / 2, w, h);
        } else if (clip.kind === "whiteboard")
          this.whiteboard(
            ctx,
            clip,
            project,
            local,
            w,
            h,
            source,
            drawingBoardId === clip.id,
          );
        else {
          const asset = project.media.find((m) => m.id === clip.mediaId);
          const frame = asset ? source(clip, asset) : undefined;
          if (frame) this.media(ctx, clip, frame, w, h);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  }
  private media(
    ctx: CanvasRenderingContext2D,
    c: Clip,
    f: FrameSource,
    w: number,
    h: number,
  ): void {
    if (!f.width || !f.height) return;
    const sx = (f.width * c.cropLeft) / 100,
      sy = (f.height * c.cropTop) / 100,
      sw = f.width * (1 - (c.cropLeft + c.cropRight) / 100),
      sh = f.height * (1 - (c.cropTop + c.cropBottom) / 100);
    const scale =
      c.fit === "cover" ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
    ctx.drawImage(
      f.source,
      sx,
      sy,
      sw,
      sh,
      (-sw * scale) / 2,
      (-sh * scale) / 2,
      sw * scale,
      sh * scale,
    );
  }
  private text(
    ctx: CanvasRenderingContext2D,
    c: Clip,
    w: number,
    h: number,
    unit: number,
  ): void {
    const size = c.fontSize * unit;
    ctx.font =
      String(c.fontWeight) +
      " " +
      size +
      "px " +
      (c.fontFamily === "DM Sans" ? '"DM Sans",sans-serif' : c.fontFamily);
    ctx.textAlign = c.textAlign;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const lines: string[] = [];
    const maxWidth = w * 0.86;
    for (const paragraph of c.text.split("\n")) {
      let line = "";
      for (const word of paragraph.split(" ")) {
        const next = line ? line + " " + word : word;
        if (ctx.measureText(next).width > maxWidth && line) {
          lines.push(line);
          line = word;
        } else line = next;
      }
      lines.push(line);
    }
    const lineHeight = size * 1.25;
    const total = lines.length * lineHeight;
    const x =
      c.textAlign === "left"
        ? -maxWidth / 2
        : c.textAlign === "right"
          ? maxWidth / 2
          : 0;
    if (c.textBackground !== "transparent") {
      const width =
        Math.min(
          maxWidth,
          Math.max(...lines.map((l) => ctx.measureText(l).width)),
        ) +
        size * 0.8;
      ctx.fillStyle = c.textBackground;
      const left =
        c.textAlign === "left"
          ? x - size * 0.4
          : c.textAlign === "right"
            ? x - width + size * 0.4
            : -width / 2;
      ctx.beginPath();
      ctx.roundRect(
        left,
        -total / 2 - size * 0.15,
        width,
        total + size * 0.3,
        size * 0.15,
      );
      ctx.fill();
    }
    lines.forEach((line, i) => {
      const y = (i - (lines.length - 1) / 2) * lineHeight;
      if (c.shadow) {
        ctx.shadowColor = "rgba(0,0,0,.55)";
        ctx.shadowBlur = 12 * unit;
        ctx.shadowOffsetY = 3 * unit;
      }
      if (c.strokeWidth) {
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = c.strokeWidth * unit;
        ctx.strokeText(line, x, y, maxWidth);
      }
      ctx.fillStyle = c.color;
      ctx.fillText(line, x, y, maxWidth);
      ctx.shadowColor = "transparent";
    });
  }
  private shape(
    ctx: CanvasRenderingContext2D,
    c: Clip,
    w: number,
    h: number,
    unit: number,
  ): void {
    const sw = (w * c.shapeWidth) / 100,
      sh = (h * c.shapeHeight) / 100;
    ctx.fillStyle = c.color;
    ctx.strokeStyle = c.stroke;
    ctx.lineWidth = c.strokeWidth * unit;
    ctx.beginPath();
    if (c.shape === "ellipse")
      ctx.ellipse(0, 0, sw / 2, sh / 2, 0, 0, Math.PI * 2);
    else if (c.shape === "arrow") {
      ctx.moveTo(-sw / 2, -sh * 0.16);
      ctx.lineTo(sw * 0.1, -sh * 0.16);
      ctx.lineTo(sw * 0.1, -sh / 2);
      ctx.lineTo(sw / 2, 0);
      ctx.lineTo(sw * 0.1, sh / 2);
      ctx.lineTo(sw * 0.1, sh * 0.16);
      ctx.lineTo(-sw / 2, sh * 0.16);
      ctx.closePath();
    } else ctx.roundRect(-sw / 2, -sh / 2, sw, sh, Math.min(sw, sh) * 0.06);
    ctx.fill();
    if (c.strokeWidth) ctx.stroke();
  }
  private whiteboard(
    ctx: CanvasRenderingContext2D,
    c: Clip,
    p: EditorProject,
    local: number,
    w: number,
    h: number,
    source: SourceProvider,
    drawing: boolean,
  ): void {
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.clip();
    if (!c.transparentBoard) this.boardPaper(ctx, c, p, w, h, source);
    const ids = c.mediaIds ?? (c.mediaId ? [c.mediaId] : []);
    const count = ids.length;
    const ink = c.boardInk ?? [];
    const progress = drawing
      ? 1
      : clamp(
          (c.inPoint + local * c.speed) /
            (c.revealDuration || c.duration * c.speed),
          0,
          1,
        );
    // Images appear first. Freehand strokes then replay in drawing order.
    const phase = progress * (count + (ink.length ? 1 : 0));
    const columns = count <= 1 ? 1 : Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / columns);
    ids.forEach((id, index) => {
      const part = clamp(phase - index, 0, 1);
      if (!part) return;
      const asset = p.media.find((m) => m.id === id);
      const frame = asset && source(c, asset);
      if (!frame) return;
      const scale = Math.min(
        ((w / columns) * 0.88) / frame.width,
        ((h / rows) * 0.86) / frame.height,
      );
      const dw = frame.width * scale,
        dh = frame.height * scale,
        x = -w / 2 + (((index % columns) + 0.5) * w) / columns - dw / 2,
        y = -h / 2 + ((Math.floor(index / columns) + 0.5) * h) / rows - dh / 2;
      const strips = 32;
      const reveal = part * strips;
      ctx.save();
      ctx.beginPath();
      for (let row = 0; row < reveal; row++) {
        const fraction = Math.min(1, reveal - row);
        ctx.rect(
          row % 2 ? x + dw * (1 - fraction) : x,
          y + (row * dh) / strips,
          dw * fraction,
          dh / strips + 0.5,
        );
      }
      ctx.clip();
      ctx.drawImage(frame.source, x, y, dw, dh);
      ctx.restore();
      if (c.whiteboardHand && part < 0.995) {
        const row = Math.floor(reveal),
          fraction = reveal - row;
        this.drawHand(
          ctx,
          w,
          local,
          x + dw * (row % 2 ? 1 - fraction : fraction),
          y + ((row + 0.5) * dh) / strips,
        );
      }
    });
    if (!ink.length || phase <= count) return;
    const length = ink.reduce((n, s) => n + s.points.length, 0);
    let remaining = (phase - count) * length;
    ctx.lineCap = ctx.lineJoin = "round";
    for (const stroke of ink) {
      const points = stroke.points;
      let [x, y] = points[0];
      ctx.beginPath();
      ctx.moveTo((x - 0.5) * w, (y - 0.5) * h);
      ctx.lineWidth = (stroke.width * w) / 1920;
      ctx.strokeStyle = stroke.color;
      for (let i = 1; i < points.length && i <= Math.ceil(remaining); i++) {
        const fraction = Math.min(1, remaining - i + 1);
        x += (points[i][0] - x) * fraction;
        y += (points[i][1] - y) * fraction;
        ctx.lineTo((x - 0.5) * w, (y - 0.5) * h);
      }
      if (points.length === 1) ctx.lineTo((x - 0.5) * w, (y - 0.5) * h);
      ctx.stroke();
      remaining -= points.length;
      if (remaining <= 0) {
        if (c.whiteboardHand && progress < 0.995)
          this.drawHand(ctx, w, local, (x - 0.5) * w, (y - 0.5) * h);
        break;
      }
    }
  }

  private drawHand(
    ctx: CanvasRenderingContext2D,
    w: number,
    local: number,
    x: number,
    y: number,
  ): void {
    if (!this.hand.complete || !this.hand.naturalWidth) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.sin(local * 22) * 0.04);
    const scale = (w / 1920) * 0.5;
    ctx.drawImage(
      this.hand,
      -654 * scale,
      -35 * scale,
      this.hand.naturalWidth * scale,
      this.hand.naturalHeight * scale,
    );
    ctx.restore();
  }

  private boardPaper(
    ctx: CanvasRenderingContext2D,
    c: Clip,
    p: EditorProject,
    w: number,
    h: number,
    source: SourceProvider,
  ): void {
    ctx.fillStyle = c.whiteboardBackground;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    const background = p.media.find(
      (m) => m.id === c.whiteboardBackgroundMediaId,
    );
    const backgroundFrame = background ? source(c, background) : undefined;
    if (backgroundFrame) {
      const scale = Math.max(
        w / backgroundFrame.width,
        h / backgroundFrame.height,
      );
      ctx.drawImage(
        backgroundFrame.source,
        (-backgroundFrame.width * scale) / 2,
        (-backgroundFrame.height * scale) / 2,
        backgroundFrame.width * scale,
        backgroundFrame.height * scale,
      );
    } else if (c.whiteboardPattern !== "plain") {
      ctx.save();
      ctx.translate(-w / 2, -h / 2);
      ctx.strokeStyle = c.whiteboardAccent;
      ctx.fillStyle = c.whiteboardAccent;
      ctx.globalAlpha *= c.whiteboardPattern === "chalk" ? 0.025 : 0.18;
      ctx.lineWidth = w / 960;
      const pattern = c.whiteboardPattern;
      if (pattern === "paper" || pattern === "dots") {
        const gap = w / (pattern === "dots" ? 44 : 66);
        for (let y = gap / 2; y < h; y += gap)
          for (let x = gap / 2; x < w; x += gap) {
            ctx.beginPath();
            ctx.arc(
              x,
              y,
              w / (pattern === "dots" ? 914 : 1920),
              0,
              Math.PI * 2,
            );
            ctx.fill();
          }
      } else {
        const gap = h / 20;
        for (let y = gap; y < h; y += gap) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }
        if (pattern === "grid")
          for (let x = gap; x < w; x += gap) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.stroke();
          }
      }
      ctx.restore();
    }
  }
}
