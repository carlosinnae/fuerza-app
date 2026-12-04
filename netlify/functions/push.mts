import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";
import webpush from "web-push";

const subject = (u?: string) => (u && u.startsWith("https://") ? u : "https://www.netlify.com");
const PUBLIC_KEY = "BKZ2vVuo3_JXhZ1SKYgyamsqNZ6ncHLIs12KBJikxJXjUNgzu97M5_CkfN_ReeSgZtYJucbsTDHXhsjUjzO1VLs";

// Guarda o borra la suscripción de un celular y sus horarios de avisos.
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

async function keyFor(endpoint: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const str = (v: unknown, max = 60) => (typeof v === "string" ? v.slice(0, max) : "");
const hhmm = (v: unknown) => (typeof v === "string" && /^\d{2}:\d{2}$/.test(v) ? v : "");

function cleanSchedule(s: any) {
  const train: Record<string, { hora: string; tipo: string }> = {};
  for (const d of ["0", "1", "2", "3", "4", "5", "6"]) {
    const t = s?.train?.[d];
    if (t && hhmm(t.hora)) train[d] = { hora: hhmm(t.hora), tipo: str(t.tipo) };
  }
  return {
    tz: str(s?.tz, 64) || "America/Argentina/Buenos_Aires",
    on: { train: !!s?.on?.train, agua: !!s?.on?.agua, ayuno: !!s?.on?.ayuno, comida: !!s?.on?.comida, peso: !!s?.on?.peso },
    train,
    fastEnd: Number.isFinite(s?.fastEnd) ? Number(s.fastEnd) : 0,
    win: s?.win && hhmm(s.win.ini) && hhmm(s.win.fin) ? { ini: hhmm(s.win.ini), fin: hhmm(s.win.fin) } : null,
    foodDay: str(s?.foodDay, 10),
    meals: Object.fromEntries(["desayuno", "almuerzo", "merienda", "cena"].filter((m) => hhmm(s?.meals?.[m])).map((m) => [m, hhmm(s.meals[m])])),
    mealsDone: { day: str(s?.mealsDone?.day, 10), ms: Array.isArray(s?.mealsDone?.ms) ? s.mealsDone.ms.filter((m: unknown) => typeof m === "string").slice(0, 6).map((m: string) => m.slice(0, 12)) : [] },
    agua: { cada: [1, 2, 3, 4].includes(Number(s?.agua?.cada)) ? Number(s.agua.cada) : 3, ini: hhmm(s?.agua?.ini) || "10:00", fin: hhmm(s?.agua?.fin) || "20:00" },
    peso: { dias: Array.isArray(s?.peso?.dias) ? [...new Set(s.peso.dias.map(Number).filter((d: number) => d >= 0 && d <= 6))] : [1, 3, 5], hora: hhmm(s?.peso?.hora) || "08:00" },
  };
}

export default async (req: Request) => {
  let body: any;
  try { body = await req.json(); } catch { return Response.json({ error: "JSON inválido" }, { status: 400 }); }
  const sub = body?.sub;
  if (!sub || typeof sub.endpoint !== "string" || sub.endpoint.length > 1000 || !sub.keys?.p256dh || !sub.keys?.auth)
    return Response.json({ error: "Suscripción inválida" }, { status: 400 });
  let host = "";
  try { const u = new URL(sub.endpoint); if (u.protocol !== "https:") throw 0; host = u.hostname; } catch { return Response.json({ error: "Endpoint inválido" }, { status: 400 }); }
  if (!PUSH_HOSTS.some((r) => r.test(host))) return Response.json({ error: "Servicio de push no admitido" }, { status: 400 });

  const store = getStore({ name: "push-subs", consistency: "strong" });
  const key = await keyFor(sub.endpoint);
  if (req.method === "DELETE" || body.off) { await store.delete(key); return Response.json({ ok: true, off: true }); }

  const prev = (await store.get(key, { type: "json" })) as any;
  await store.setJSON(key, {
    sub: { endpoint: sub.endpoint, keys: { p256dh: str(sub.keys.p256dh, 200), auth: str(sub.keys.auth, 100) } },
    s: cleanSchedule(body.schedule),
    sent: prev?.sent || {},
    updated: Date.now(),
  });
  if (body.test) {
    const priv = Netlify.env.get("VAPID_PRIVATE_KEY");
    if (!priv) return Response.json({ ok: true, test: "sin-clave" });
    webpush.setVapidDetails(subject(Netlify.env.get("URL")), PUBLIC_KEY, priv);
    try {
      await webpush.sendNotification(sub, JSON.stringify({ title: "¡Avisos activados! 🔔", body: "Así te van a llegar los recordatorios de Fuerza.", tag: "test", url: "/#hoy" }), { TTL: 600 });
    } catch (e: any) { return Response.json({ ok: true, test: "error", code: e?.statusCode || 0 }); }
    return Response.json({ ok: true, test: "enviado" });
  }
  return Response.json({ ok: true });
};

export const config: Config = { path: "/api/push", method: ["POST", "DELETE"] };
