import { createHash, randomBytes } from "node:crypto";
import { Inngest } from "inngest";
import pino from "pino";

export const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`${name} is not set`);
  return v;
};

export const log = pino({ level: process.env.LOG_LEVEL ?? "info", base: { app: process.env.WHISK_APP_NAME } });

export type Identity = {
  audience: "anonymous" | "team" | "customer" | "service";
  userId?: string;
  email?: string;
  name?: string;
  groups: string[];
  roles: string[];
  requestId: string;
  guest?: boolean;
};

const list = (v: string | undefined) => (v ?? "").split(",").filter(Boolean);

const fromHeaders = (h: (name: string) => string | undefined): Identity => ({
  audience: (h("x-whisk-audience") as Identity["audience"]) ?? "anonymous",
  userId: h("x-whisk-user-id"),
  email: h("x-whisk-email"),
  name: h("x-whisk-name"),
  groups: list(h("x-whisk-groups")),
  roles: list(h("x-whisk-roles")),
  requestId: h("x-whisk-request-id") ?? "",
});

export const identity = (h: (name: string) => string | undefined): Identity => mode.guest(fromHeaders(h), h("cookie"));

export const canAdmin = (id: Identity) =>
  id.audience === "team" && (["owner", "admin"].some((r) => id.roles.includes(r)) || id.groups.includes("training-admins"));
export const canEdit = (id: Identity) => canAdmin(id) || (id.audience === "team" && (id.roles.includes("developer") || id.groups.includes("trainers")));

export const appApi = (path: string) => env("WHISK_QUEUE_URL").replace(/\/events$/, "") + path;

export type ApiError = { code: string; message: string; fix?: string };

export const whiskApi = async <T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> => {
  const refused = mode.refuse(method, path);
  if (refused) throw Object.assign(new Error(refused.message), { api: refused });
  if (devStub()) return (await devApi(path, body, method)) as T;
  const res = await fetch(appApi(path), {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${env("WHISK_SERVICE_TOKEN")}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: ApiError };
  if (!res.ok) throw Object.assign(new Error(json.error?.message ?? `Whisk API ${res.status}`), { api: json.error });
  return json as T;
};

export const inngest = new Inngest({
  id: process.env.WHISK_APP_NAME ?? "training",
  eventKey: process.env.WHISK_INNGEST_EVENT_KEY,
  signingKey: process.env.WHISK_INNGEST_SIGNING_KEY,
  baseUrl: process.env.WHISK_INNGEST_URL,
  isDev: process.env.WHISK_DEV === "1",
  logger: log,
});

export const queueAvailable = () => !!process.env.WHISK_QUEUE_URL && !!process.env.WHISK_SERVICE_TOKEN;

export const enqueue = async (name: string, data: unknown, dedupeKey?: string): Promise<void> => {
  const res = await fetch(env("WHISK_QUEUE_URL"), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env("WHISK_SERVICE_TOKEN")}` },
    body: JSON.stringify({ name, data, dedupe_key: dedupeKey }),
  });
  if (!res.ok) throw new Error(`enqueue ${name}: ${res.status} ${await res.text()}`);
};
export const isPreview = () => (process.env.WHISK_ENV ?? "").startsWith("preview:");

export type Mode = {
  guest: (id: Identity, cookies: string | undefined) => Identity;
  refuse: (method: string, path: string) => ApiError | undefined;
  hold: boolean;
  locked?: string;
  keysNote?: string;
  challengeForms: boolean;
};

export const plainMode: Mode = { guest: (id) => id, refuse: () => undefined, hold: false, challengeForms: false };
let mode: Mode = plainMode;
export const setMode = (m: Mode) => {
  mode = m;
};
export const currentMode = () => mode;

export const devStub = () => process.env.WHISK_DEV === "1" && !process.env.WHISK_QUEUE_URL;
const devBase = () => process.env.WHISK_PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 8080}`;

export const devApi = async (path: string, body: unknown, method: string): Promise<unknown> => {
  const b = (body ?? {}) as Record<string, string>;
  if (path === "/customers" && method === "POST") {
    const id = `dev_${createHash("sha256").update(String(b.email).toLowerCase()).digest("hex").slice(0, 16)}`;
    return { id, email: b.email, name: b.name ?? "", status: "invited", invite_url: `${devBase()}/?invite=${id}` };
  }
  if (path === "/uploads" && method === "POST") {
    const id = `up${randomBytes(8).toString("hex")}`;
    return { id, url: `${devBase()}/.dev/storage/${id}`, fields: { key: id } };
  }
  const up = /^\/uploads\/([A-Za-z0-9_-]+)$/.exec(path);
  if (up && method === "GET") return { id: up[1], status: "clean", url: `${devBase()}/.dev/storage/${up[1]}` };
  if (path === "/email/send") {
    log.info({ to: b.to, subject: b.subject }, "dev: email not sent");
    return { id: "dev" };
  }
  throw Object.assign(new Error(`No local stand-in for ${method} ${path}`), { api: { code: "DEV_STUB", message: "Not available locally." } });
};
