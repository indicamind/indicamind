import { EditorProject, uid, validateProject } from "./model";
export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  duration: number;
}
export class EditorStore {
  private connection?: Promise<IDBDatabase>;
  private open(): Promise<IDBDatabase> {
    this.connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("indicamind-video-editor", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("projects", { keyPath: "id" });
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.connection = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () =>
        reject(
          new Error("Close other editor tabs to upgrade browser storage."),
        );
    }).catch((error) => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }
  async list(): Promise<ProjectSummary[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const result: ProjectSummary[] = [];
      const request = db
        .transaction("projects")
        .objectStore("projects")
        .openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve(result.sort((a, b) => b.updatedAt - a.updatedAt));
          return;
        }
        const p = cursor.value as EditorProject;
        result.push({
          id: p.id,
          name: p.name,
          updatedAt: p.updatedAt,
          duration: Math.max(0, ...p.clips.map((c) => c.start + c.duration)),
        });
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
  }
  async load(id: string): Promise<EditorProject | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const r = db.transaction("projects").objectStore("projects").get(id);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async save(project: EditorProject): Promise<void> {
    return this.write("put", project);
  }
  async delete(id: string): Promise<void> {
    return this.write("delete", id);
  }
  private async write(
    kind: "put" | "delete",
    value: EditorProject | string,
  ): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects", "readwrite");
      const store = tx.objectStore("projects");
      if (kind === "put") store.put(value);
      else store.delete(value as string);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(tx.error ?? new Error("Browser storage write interrupted."));
    });
  }
}
function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
export async function encodeProject(project: EditorProject): Promise<Blob> {
  const media = await Promise.all(
    project.media.map(async ({ blob, ...asset }) => ({
      ...asset,
      type: blob.type,
      data: await base64(blob),
    })),
  );
  return new Blob(
    [JSON.stringify({ format: "indicamind-video-project", ...project, media })],
    { type: "application/json" },
  );
}
export async function decodeProject(file: Blob): Promise<EditorProject> {
  const raw = JSON.parse(await file.text());
  if (raw.format !== "indicamind-video-project" || !Array.isArray(raw.media))
    throw new Error("Choose an Indica Mind .ivideo project backup.");
  raw.media = raw.media.map((m: Record<string, unknown>) => {
    if (typeof m["data"] !== "string" || typeof m["type"] !== "string")
      throw new Error("Missing project media.");
    const data = atob(m["data"]);
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    return { ...m, blob: new Blob([bytes], { type: m["type"] }) };
  });
  const project = validateProject(raw);
  project.id = uid();
  project.name += " (imported)";
  return project;
}
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function filename(name: string): string {
  return (
    name
      .trim()
      .replace(/[^a-z0-9_-]+/gi, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 100) || "untitled-film"
  );
}
