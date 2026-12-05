import type { Context, Hono } from "hono";
import { html } from "hono/html";
import { sql } from "./db.js";
import { sampleData } from "./seed.js";
import * as store from "./store.js";
import { render, who } from "./web.js";
import { inngest, log, setMode, type ApiError, type Identity, type Mode } from "./whisk.js";

export const demoOn = (env: Readonly<Record<string, string | undefined>>) => env.DEMO === "1";

export const cookieName = "guest";
export const guestId = "demo-guest";

export const cookieValue = (header: string | undefined, name: string): string | undefined =>
  (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.includes("="))
    .map((part) => [part.slice(0, part.indexOf("=")).trim(), part.slice(part.indexOf("=") + 1).trim()] as const)
    .find(([key]) => key === name)?.[1];

export const asGuest = (id: Identity, cookies: string | undefined): Identity =>
  id.audience !== "anonymous" || cookieValue(cookies, cookieName) !== "1"
    ? id
    : { audience: "team", userId: guestId, email: "guest@example.com", name: "Guest", roles: ["member"], groups: ["trainers", "training-admins"], requestId: id.requestId, guest: true };

export const refusals = {
  invites: {
    code: "DEMO_INVITES_OFF",
    message: "The demo does not invite anyone, because each invite makes a real Whisk customer.",
    fix: "Deploy your own copy of the portal to invite your customers. The sample learners show what invited learners look like.",
  },
  uploads: {
    code: "DEMO_UPLOADS_OFF",
    message: "The demo does not take files.",
    fix: "Deploy your own copy of the portal to upload videos and coursework.",
  },
  email: {
    code: "DEMO_EMAIL_HELD",
    message: "The demo records emails and never sends them.",
    fix: "Deploy your own copy of the portal to send email.",
  },
  locked: {
    code: "DEMO_SETTING_LOCKED",
    message: "This setting points outside the portal, so the demo shows it read-only.",
    fix: "Deploy your own copy of the portal to set your own email and webhooks.",
  },
} as const satisfies Record<string, ApiError>;
type Refusal = keyof typeof refusals;

export const refusal = (method: string, path: string): ApiError | undefined =>
  method !== "POST" ? undefined : path === "/customers" ? refusals.invites : path === "/uploads" ? refusals.uploads : path === "/email/send" ? refusals.email : undefined;

export const startCookie = `${cookieName}=1; HttpOnly; Secure; SameSite=Lax; Path=/`;
export const leaveCookie = `${cookieName}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

export const tablesToEmpty = (tables: readonly string[]) => tables.filter((t) => t !== "schema_migrations");

export const demoMode: Mode = {
  guest: asGuest,
  refuse: refusal,
  hold: true,
  locked: `${refusals.locked.message} ${refusals.locked.fix}`,
  challengeForms: true,
  keysNote: "In the demo, keys work on the sample data and are removed every night.",
};

const refusedPosts: readonly { path: string; why: Refusal; as: "page" | "json"; back: string }[] = [
  { path: "/edit/learners/add", why: "invites", as: "page", back: "/edit/learners" },
  { path: "/edit/learners/:user/resend", why: "invites", as: "page", back: "/edit/learners" },
  { path: "/edit/lessons/:id/upload", why: "uploads", as: "json", back: "" },
  { path: "/learn/:course/:lesson/upload", why: "uploads", as: "json", back: "" },
  { path: "/edit/settings/email", why: "locked", as: "page", back: "/edit/settings" },
  { path: "/edit/settings/api/webhooks", why: "locked", as: "page", back: "/edit/settings/api" },
  { path: "/edit/settings/api/webhooks/:id", why: "locked", as: "page", back: "/edit/settings/api" },
];

const landing = (portal: string) => html`
<div class="wrap" style="padding:72px 24px 96px">
  <section class="panel" style="max-width:38rem;margin:0 auto;text-align:center;padding:40px 28px">
    <span class="badge accent">Live demo</span>
    <h1 style="margin:16px 0 8px">${portal}</h1>
    <p class="lead" style="margin:0 auto 24px;max-width:32rem">A training portal for your customers: courses with videos, quizzes, coursework and certificates. Look around as a trainer, mark the work that is waiting, and take the sample course yourself.</p>
    <form method="post" action="/demo/start"><button class="btn primary">Look around</button></form>
    <p class="small muted" style="margin:20px 0 0">No sign-up. Emails and webhooks are recorded, never sent. Everything starts fresh each night.</p>
  </section>
</div>`;

const refusedPage = (r: ApiError, back: string) => html`
<div class="wrap" style="padding:80px 24px"><div class="empty">
  <h2>Not in the demo</h2>
  <p>${r.message}</p>
  <p>${r.fix}</p>
  <p class="small"><code>${r.code}</code></p>
  <a class="btn primary" href="${back}">Back</a>
</div></div>`;

const refuse = async (c: Context, why: Refusal, as: "page" | "json", back: string): Promise<Response> => {
  const r = refusals[why];
  if (as === "json") return c.json({ error: `${r.message} ${r.fix}`, code: r.code, fix: r.fix }, 403);
  return render(c, "Not in the demo", refusedPage(r, back), { status: 403 });
};

export const reset = () =>
  sql.begin(async (tx) => {
    const found = await tx<{ tablename: string }[]>`select tablename from pg_tables where schemaname = current_schema()`;
    const tables = tablesToEmpty(found.map((r) => r.tablename));
    if (tables.length) await tx`truncate ${tx(tables)} restart identity cascade`;
    await tx`insert into settings (id) values (1) on conflict do nothing`;
    await sampleData(tx, true);
    return tables.length;
  });

const demoReset = inngest.createFunction({ id: "demo-reset", triggers: [{ cron: "TZ=America/New_York 0 3 * * *" }] }, async ({ step }) =>
  step.run("reset", async () => ({ emptied: await reset() })),
);

export const demo = (app: Hono, env: Readonly<Record<string, string | undefined>> = process.env) => {
  if (!demoOn(env)) return [];
  setMode(demoMode);

  app.post("/demo/start", (c) => {
    c.header("Set-Cookie", startCookie);
    return c.redirect("/edit", 303);
  });
  app.get("/demo/leave", (c) => {
    c.header("Set-Cookie", leaveCookie);
    return c.redirect("/", 303);
  });

  app.get("/", async (c, next) => {
    if (who(c).audience !== "anonymous") return next();
    return render(c, "Live demo", landing((await store.settings()).portal_name));
  });

  for (const r of refusedPosts) app.post(r.path, (c) => refuse(c, r.why, r.as, r.back));

  log.info("demo mode is on");
  return [demoReset];
};
