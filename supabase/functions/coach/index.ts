// Coach IA de Fuerza: recibe el pedido de la app, verifica al usuario,
// controla el tope diario y le pregunta a Claude. La clave de Claude vive
// solo acá (secreto ANTHROPIC_API_KEY), nunca en el celular.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const LIMITE_DIARIO = 40;
const MODELO = { default: "claude-opus-5-5", quick: "claude-haiku-5-5" } as const;
const ORIGENES = ["https://peaceful-crumble-7a546f.netlify.app"];

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  const ok = ORIGENES.includes(o) || /^https:\/\/[a-z0-9-]+--peaceful-crumble-7a546f\.netlify\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
  return {
    "Access-Control-Allow-Origin": ok ? o : ORIGENES[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

type Img = { media_type: string; data: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);

  // 1. ¿Quién pregunta?
  const auth = req.headers.get("Authorization") || "";
  const jwt = auth.replace(/^Bearer\s+/i, "");
  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!);
  const { data: u } = await anon.auth.getUser(jwt);
  if (!u?.user) return json(req, { error: "Iniciá sesión", code: "login" }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json(req, { error: "Pedido inválido", code: "bad" }, 400); }
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (body?.ping) return json(req, { ok: true, ai: !!key });
  if (!key) return json(req, { error: "La IA todavía no está activada", code: "no_key" }, 503);

  // 2. Validar lo que manda la app
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  if (!msgs.length || msgs.length > 24) return json(req, { error: "Pedido inválido", code: "bad" }, 400);
  const messages: Anthropic.MessageParam[] = [];
  for (const m of msgs) {
    if ((m?.role !== "user" && m?.role !== "assistant") || typeof m?.content !== "string" || m.content.length > 30000)
      return json(req, { error: "Pedido inválido", code: "bad" }, 400);
    messages.push({ role: m.role, content: m.content });
  }
  if (messages[0].role !== "user") return json(req, { error: "Pedido inválido", code: "bad" }, 400);
  const imgs: Img[] = Array.isArray(body?.images) ? body.images.slice(0, 1) : [];
  for (const i of imgs) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(i?.media_type) || typeof i?.data !== "string" || i.data.length > 3_000_000)
      return json(req, { error: "Imagen inválida", code: "bad" }, 400);
  }
  if (imgs.length) {
    const last = messages[messages.length - 1];
    if (last.role !== "user") return json(req, { error: "Pedido inválido", code: "bad" }, 400);
    last.content = [
      ...imgs.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.media_type as "image/jpeg", data: i.data } })),
      { type: "text" as const, text: last.content as string },
    ];
  }

  // 3. Tope diario por persona (función atómica en la base)
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: n, error: e1 } = await admin.rpc("ia_sumar", { uid: u.user.id, limite: LIMITE_DIARIO });
  if (e1) return json(req, { error: "Error interno", code: "error" }, 500);
  if ((n as number) > LIMITE_DIARIO) return json(req, { error: "Llegaste al límite de hoy", code: "limit" }, 429);

  // 4. Preguntarle a Claude y pasar el texto a la app a medida que llega
  const client = new Anthropic({ apiKey: key });
  const quick = body?.tier === "quick";
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(c) {
      try {
        const s = quick
          ? client.messages.stream({
              model: MODELO.quick,
              max_tokens: 4000,
              output_config: { effort: "low" },
              messages,
            })
          : client.beta.messages.stream({
              model: MODELO.default,
              max_tokens: 8000,
              output_config: { effort: "low" },
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
              messages,
            } as any);
        s.on("text", (t: string) => c.enqueue(enc.encode(t)));
        const msg: any = await s.finalMessage();
        if (msg.stop_reason === "refusal") c.enqueue(enc.encode("\nNo puedo ayudarte con eso."));
      } catch (err) {
        let code = "error";
        if (err instanceof Anthropic.RateLimitError) code = "rate_limited";
        else if (err instanceof Anthropic.AuthenticationError) code = "no_key";
        console.error("coach:", err);
        c.enqueue(enc.encode("\u0000" + code));
      }
      c.close();
    },
  });
  return new Response(stream, { headers: { ...cors(req), "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
});
