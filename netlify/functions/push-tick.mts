import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";
import webpush from "web-push";

// Corre cada 15 minutos (UTC) y manda los avisos que tocan según la hora local de cada persona.
const subject = (u?: string) => (u && u.startsWith("https://") ? u : "https://www.netlify.com");
const PUBLIC_KEY = "BKZ2vVuo3_JXhZ1SKYgyamsqNZ6ncHLIs12KBJikxJXjUNgzu97M5_CkfN_ReeSgZtYJucbsTDHXhsjUjzO1VLs";

function local(tz: string, now: Date) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now).map((x) => [x.type, x.value]));
    const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
    return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute), wd };
  } catch { return local("America/Argentina/Buenos_Aires", now); }
}
const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const due = (nowMin: number, target: number) => nowMin >= target && nowMin < target + 15; // ventana del tick

export default async () => {
  const priv = Netlify.env.get("VAPID_PRIVATE_KEY");
  if (!priv) { console.log("Falta VAPID_PRIVATE_KEY"); return; }
  webpush.setVapidDetails(subject(Netlify.env.get("URL")), PUBLIC_KEY, priv);

  const store = getStore({ name: "push-subs", consistency: "strong" });
  const { blobs } = await store.list();
  const now = new Date();
  let sentCount = 0;

  for (const { key } of blobs) {
    const rec = (await store.get(key, { type: "json" })) as any;
    if (!rec?.sub || !rec?.s) continue;
    const s = rec.s, L = local(s.tz, now), msgs: { id: string; title: string; body: string; tag: string }[] = [];

    // 1) Entreno: 1 hora antes del horario del día (wd: 0 = domingo)
    const tr = s.train?.[String(L.wd)];
    if (s.on.train && tr && due(L.min, toMin(tr.hora) - 60))
      msgs.push({ id: "train-" + L.day, title: "Hoy toca " + (tr.tipo || "entrenar") + " 💪", body: "Tu entreno es a las " + tr.hora + ". Tocá para ver los ejercicios.", tag: "train" });

    // 2) Agua: cada X horas entre "ini" y "fin" (antes: 11, 15 y 18 h)
    if (s.on.agua) {
      const A = s.agua || { cada: 3, ini: "11:00", fin: "18:00" };
      for (let t = toMin(A.ini); t <= toMin(A.fin); t += A.cada * 60) if (due(L.min, t))
        msgs.push({ id: "agua-" + t + "-" + L.day, title: "Hora de tomar agua 💧", body: "Un vaso ahora te ayuda a llegar a tu meta del día.", tag: "agua" });
    }

    // 2b) Peso: los días elegidos (0 = domingo) a la hora elegida
    if (s.on.peso && s.peso?.dias?.includes(L.wd) && due(L.min, toMin(s.peso.hora)))
      msgs.push({ id: "peso-" + L.day, title: "Hora de pesarte ⚖️", body: "En ayunas y después del baño. Anotalo en Fuerza.", tag: "peso" });

    // 3) Ayuno: fin de un ayuno manual, o apertura/cierre del horario para comer
    if (s.on.ayuno) {
      const ms = now.getTime();
      if (s.fastEnd && ms >= s.fastEnd && ms < s.fastEnd + 30 * 60e3)
        msgs.push({ id: "fast-" + s.fastEnd, title: "¡Terminaste tu ayuno! 🎉", body: "Ya podés comer. Empezá con algo con proteína.", tag: "ayuno" });
      if (s.win) {
        if (due(L.min, toMin(s.win.ini))) msgs.push({ id: "win-ini-" + L.day, title: "Ya podés comer 🍽️", body: "Arrancó tu horario para comer, hasta las " + s.win.fin + ".", tag: "ayuno" });
        if (due(L.min, toMin(s.win.fin) - 30)) msgs.push({ id: "win-fin-" + L.day, title: "Te quedan 30 minutos para comer ⏳", body: "A las " + s.win.fin + " empieza tu ayuno.", tag: "ayuno" });
      }
    }

    // 4) Comidas: a la hora de cada comida si todavía no la anotó
    const MN: Record<string, string> = { desayuno: "el desayuno 🍳", almuerzo: "el almuerzo 🍗", merienda: "la merienda 🧉", cena: "la cena 🍽️" };
    const done: string[] = s.mealsDone?.day === L.day ? s.mealsDone.ms || [] : [];
    if (s.on.comida && s.meals) for (const m of Object.keys(s.meals)) if (!done.includes(m) && due(L.min, toMin(s.meals[m])))
      msgs.push({ id: "meal-" + m + "-" + L.day, title: "Hora de " + (MN[m] || m), body: "Cuando comas, anotalo con un toque.", tag: "comida-" + m });
    // 4b) Si no hay horarios de comidas (versión vieja): 21 h si hoy no anotó nada
    if (s.on.comida && !(s.meals && Object.keys(s.meals).length) && s.foodDay !== L.day && due(L.min, 21 * 60))
      msgs.push({ id: "food-" + L.day, title: "¿Anotaste lo que comiste hoy? 📝", body: "Tomate un minuto para cargar tus comidas.", tag: "comida" });

    const fresh = msgs.filter((m) => !rec.sent?.[m.id]);
    if (!fresh.length) continue;
    let gone = false;
    for (const m of fresh) {
      try {
        await webpush.sendNotification(rec.sub, JSON.stringify({ title: m.title, body: m.body, tag: m.tag, url: "/#hoy" }), { TTL: 3600 });
        rec.sent[m.id] = Date.now(); sentCount++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) { gone = true; break; }
        console.log("push error", e?.statusCode || e?.message);
      }
    }
    if (gone) { await store.delete(key); continue; }
    const cut = Date.now() - 3 * 864e5; // limpiar registros viejos
    for (const k of Object.keys(rec.sent)) if (rec.sent[k] < cut) delete rec.sent[k];
    await store.setJSON(key, rec);
  }
  console.log("avisos enviados:", sentCount);
};

export const config: Config = { schedule: "*/15 * * * *" }; // cada 15 min, en UTC
