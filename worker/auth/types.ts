/**
 * Minimal runtime-agnostic D1 & Durable Object interfaces for Interleaf's
 * donated auth subsystem. Zero `@cloudflare/workers-types` dependency so
 * Cloudflare Workers, open-source `workerd`, and `bun:sqlite` tests all share
 * the exact same TypeScript code.
 */

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<{ success?: boolean; meta?: Record<string, unknown> }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]>;
}

export interface DurableObjectStubLike {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface SqlStorageCursor {
  toArray(): Record<string, unknown>[];
}

export interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlStorageCursor;
}

export interface DurableObjectStateLike {
  readonly storage: {
    readonly sql: SqlStorageLike;
    setAlarm?(scheduledTime: number | Date): Promise<void>;
    deleteAlarm?(): Promise<void>;
    getAlarm?(): Promise<number | null>;
    deleteAll?(): Promise<void>;
  };
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  code: string;
  fromAddress?: string;
}

export interface ServiceFetcherLike {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface AuthEnv {
  DB: D1DatabaseLike;
  USER_LEAFS: DurableObjectNamespaceLike;
  ROUTE_BIBLE?: ServiceFetcherLike;
  APPLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  SSH_HOST?: string;
  SSH_GATEWAY_SECRET?: string;
  sendEmail?: (msg: EmailMessage) => Promise<void>;
  fetchJwks?: typeof fetch;
  fetchGoogleToken?: typeof fetch;
  now?: () => number;
}
