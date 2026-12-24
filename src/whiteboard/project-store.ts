export interface SavedAsset {
  id: string;
  name: string;
  blob: Blob;
}

export interface SavedScene {
  id: string;
  name: string;
  duration: number;
  kind?: "whiteboard" | "video";
  assets?: SavedAsset[];
  videoBlob?: Blob;
  /** Legacy single-image fields retained for automatic migration. */
  blob?: Blob;
}

export interface SavedProject {
  id: string;
  name: string;
  updatedAt: number;
  scenes: SavedScene[];
  audioBlob?: Blob;
  audioName?: string;
  audioTracks?: SavedAudioTrack[];
  background?: SavedBackground;
}

export interface SavedBackground {
  id: string;
  name: string;
  blob?: Blob;
}

export interface SavedAudioTrack {
  id: string;
  name: string;
  blob: Blob;
  duration: number;
}

export class ProjectStore {
  private readonly databaseName = "scribble-studio";
  private readonly storeName = "projects";
  private connection?: Promise<IDBDatabase>;

  async load(id = "local-project"): Promise<SavedProject | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db
        .transaction(this.storeName, "readonly")
        .objectStore(this.storeName)
        .get(id);
      request.onsuccess = () =>
        resolve(request.result as SavedProject | undefined);
      request.onerror = () => reject(request.error);
    });
  }

  async list(): Promise<SavedProject[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db
        .transaction(this.storeName, "readonly")
        .objectStore(this.storeName)
        .getAll();
      request.onsuccess = () =>
        resolve(
          (request.result as SavedProject[]).sort(
            (a, b) => b.updatedAt - a.updatedAt,
          ),
        );
      request.onerror = () => reject(request.error);
    });
  }

  async delete(id: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readwrite");
      transaction.objectStore(this.storeName).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transaction.error ?? new Error("Project deletion was interrupted"),
        );
    });
  }

  async save(project: SavedProject): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readwrite");
      transaction.objectStore(this.storeName).put(project);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Project save was interrupted"));
    });
  }

  async clear(): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readwrite");
      transaction.objectStore(this.storeName).delete("local-project");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transaction.error ?? new Error("Project deletion was interrupted"),
        );
    });
  }

  private open(): Promise<IDBDatabase> {
    this.connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.databaseName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.storeName))
          db.createObjectStore(this.storeName, { keyPath: "id" });
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close();
          this.connection = undefined;
        };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () =>
        reject(new Error("Close other studio tabs to allow storage upgrades"));
    }).catch((error) => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }
}
