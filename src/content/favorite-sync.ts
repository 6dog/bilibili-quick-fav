import { FavoriteCache, validConfirmedFavorite, type ConfirmedFavorite, type FavoriteScope } from "../shared/favorite-cache";

export interface FavoriteSync {
  read(scope: FavoriteScope): Promise<ConfirmedFavorite | null>;
  confirm(record: ConfirmedFavorite): Promise<void>;
  subscribe(listener: (record: ConfirmedFavorite) => void): () => void;
  resume?(): Promise<void>;
}

export class RuntimeFavoriteSync implements FavoriteSync {
  readonly #listeners = new Set<(record: ConfirmedFavorite) => void>();
  readonly #mirror = new FavoriteCache();
  #port: chrome.runtime.Port | null = null;
  readonly #source = crypto.randomUUID();
  #resumedPort: chrome.runtime.Port | null = null;
  #resuming: Promise<void> | null = null;

  private connect(): void {
    if (this.#port) return;
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.connect) return;
      const port = chrome.runtime.connect({ name: "qfav-favorites" });
      this.#port = port;
      port.onMessage.addListener((message) => {
        if (!validConfirmedFavorite(message?.record)) return;
        this.#mirror.remember(message.record);
        if (message?.source === this.#source) return;
        for (const listener of this.#listeners) listener(message.record);
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (this.#port === port) this.#port = null;
      });
    } catch {
      this.#port = null;
    }
  }

  resume(): Promise<void> {
    this.connect();
    if (!this.#port || this.#resumedPort === this.#port) return Promise.resolve();
    if (this.#resuming) return this.#resuming;
    const port = this.#port;
    this.#resuming = (async () => {
      try {
        const value = await chrome.runtime.sendMessage({ type: "QFAV_FAVORITE_RESUME" });
        if (this.#port !== port || !Array.isArray(value?.records)) return;
        for (const record of value.records) {
          if (validConfirmedFavorite(record)) {
            this.#mirror.remember(record);
            for (const listener of this.#listeners) listener(record);
          }
        }
        this.#resumedPort = port;
      } catch {
        /* Optional local relay must not prevent direct favorites. */
      }
    })().finally(() => {
      this.#resuming = null;
    });
    return this.#resuming;
  }

  async read(scope: FavoriteScope): Promise<ConfirmedFavorite | null> {
    this.connect();
    if (this.#port && this.#resumedPort === this.#port) {
      return this.#mirror.read(scope);
    }
    try {
      const value = await chrome.runtime.sendMessage({ type: "QFAV_FAVORITE_READ", scope });
      if (validConfirmedFavorite(value?.record)) {
        this.#mirror.remember(value.record);
        return value.record;
      }
      return null;
    } catch {
      return null;
    }
  }

  async confirm(record: ConfirmedFavorite): Promise<void> {
    this.#mirror.remember(record);
    this.connect();
    try {
      await chrome.runtime.sendMessage({ type: "QFAV_FAVORITE_CONFIRM", record, source: this.#source });
    } catch {
      /* Confirmation still succeeds locally if the optional relay is unavailable. */
    }
  }

  subscribe(listener: (record: ConfirmedFavorite) => void): () => void {
    this.#listeners.add(listener);
    this.connect();
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) {
        this.#port?.disconnect();
        this.#port = null;
      }
    };
  }
}
