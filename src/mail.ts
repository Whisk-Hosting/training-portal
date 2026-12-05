import { mailOn } from "./model.js";
import type { Settings } from "./store.js";
import { whiskApi } from "./whisk.js";

export type Mail = { to: string; subject: string; html: string; text: string };

const fromHeader = (s: Settings) => (s.email_from ? `"${s.portal_name.replace(/["\\\r\n]/g, "")}" <${s.email_from}>` : undefined);

export const deliver = async (s: Settings, m: Mail): Promise<"sent" | "skipped"> => {
  if (!mailOn(s)) return "skipped";
  await whiskApi("/email/send", { to: m.to, subject: m.subject, html: m.html, text: m.text, from: fromHeader(s), reply_to: s.notify_email || undefined });
  return "sent";
};

export const mailIsOn = (s: Settings) => mailOn(s);
