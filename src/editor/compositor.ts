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
    selected?: string,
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
          this.whiteboard(ctx, clip, project, local, w, h, source);
        else {
          const asset = project.media.find((m) => m.id === clip.mediaId);
          const frame = asset ? source(clip, asset) : undefined;
          if (frame) this.media(ctx, clip, frame, w, h);
        }
        if (selected === clip.id) {
          ctx.filter = "none";
          ctx.globalAlpha = 1;
          ctx.strokeStyle = "#9b8aff";
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(-w * 0.45, -h * 0.45, w * 0.9, h * 0.9);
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
    const ids = c.mediaIds ?? (c.mediaId ? [c.mediaId] : []);
    const count = ids.length;
    const columns = count <= 1 ? 1 : Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / columns);
    ids.forEach((id, index) => {
      const asset = p.media.find((m) => m.id === id);
      if (!asset) return;
      const frame = source(c, asset);
      if (!frame) return;
      const progress = clamp(
        ((c.inPoint + local * c.speed) /
          (c.revealDuration || c.duration * c.speed)) *
          count -
          index,
        0,
        1,
      );
      if (!progress) return;
      const cellW = (w / columns) * 0.88,
        cellH = (h / rows) * 0.86,
        scale = Math.min(cellW / frame.width, cellH / frame.height);
      const dw = frame.width * scale,
        dh = frame.height * scale,
        x = -w / 2 + (((index % columns) + 0.5) * w) / columns - dw / 2,
        y = -h / 2 + ((Math.floor(index / columns) + 0.5) * h) / rows - dh / 2;
      const strips = 32;
      const reveal = progress * strips;
      for (let row = 0; row < strips; row++) {
        const part = clamp(reveal - row, 0, 1);
        if (!part) break;
        const rh = dh / strips;
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          row % 2 ? x + dw * (1 - part) : x,
          y + row * rh,
          dw * part,
          rh + 0.5,
        );
        ctx.clip();
        ctx.drawImage(frame.source, x, y, dw, dh);
        ctx.restore();
      }
      if (
        c.whiteboardHand &&
        progress < 0.995 &&
        this.hand.complete &&
        this.hand.naturalWidth
      ) {
        const row = Math.min(strips - 1, Math.floor(reveal)),
          part = reveal - row;
        const hx = x + dw * (row % 2 ? 1 - part : part),
          hy = y + ((row + 0.5) * dh) / strips;
        ctx.save();
        ctx.translate(hx, hy);
        ctx.rotate(Math.sin(local * 22) * 0.04);
        const handScale = (w / 1920) * 0.5;
        ctx.drawImage(
          this.hand,
          -654 * handScale,
          -35 * handScale,
          this.hand.naturalWidth * handScale,
          this.hand.naturalHeight * handScale,
        );
        ctx.restore();
      }
    });
  }
}
