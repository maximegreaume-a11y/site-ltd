import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

// Variables à définir dans Netlify (Site configuration > Environment variables) :
//   ADMIN_PASSWORD      (obligatoire) mot de passe de l'espace admin
//   DISCORD_WEBHOOK_URL (optionnel)  prévient la direction sur Discord à chaque CV

const DEFAULT_Q = [
  "Pouvez-vous vous présenter en quelques mots ?",
  "Pourquoi souhaitez-vous rejoindre notre entreprise ?",
  "Énumérez 3 de vos qualités.",
  "Énumérez 3 de vos défauts.",
  "Où vous voyez-vous dans 5 ans ?",
  "Parlez-moi d’une expérience passée dont vous êtes fier.",
  "Comment réagissez-vous face à un conflit ou à une situation de stress ?",
  "Quelles sont vos disponibilités et vos prétentions salariales ?",
];

const json = (d, s = 200) =>
  new Response(JSON.stringify(d), {
    status: s,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
const store = () => getStore("sandy-shores");
const secret = () => process.env.TOKEN_SECRET || process.env.ADMIN_PASSWORD || "";
const sign = (p) => crypto.createHmac("sha256", secret()).update(p).digest("base64url");
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

function sameText(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function makeToken() {
  const p = String(Date.now() + 12 * 3600e3);
  return p + "." + sign(p);
}
function tokenOk(req) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const [p, s] = t.split(".");
  if (!p || !s || !secret()) return false;
  const a = Buffer.from(s), b = Buffer.from(sign(p));
  return a.length === b.length && crypto.timingSafeEqual(a, b) && Number(p) > Date.now();
}
async function getQuestions() {
  const q = await store().get("questions", { type: "json" });
  return Array.isArray(q) ? q : DEFAULT_Q.map((t, i) => ({ id: "q" + i, t, on: true }));
}

export default async (req) => {
  const path = new URL(req.url).pathname.replace(/^\/api/, "") || "/";
  const m = req.method;
  try {
    // ---- public ----
    if (m === "GET" && path === "/questions") {
      const all = await getQuestions();
      return json(all.filter((q) => q.on).map((q) => ({ id: q.id, t: q.t })));
    }
    if (m === "POST" && path === "/cv") {
      const b = await req.json().catch(() => null);
      const nom = clip(b?.nom, 100), tel = clip(b?.tel, 30);
      if (!nom || !tel) return json({ error: "Nom et téléphone obligatoires." }, 400);
      const rep = (Array.isArray(b?.rep) ? b.rep : []).slice(0, 50)
        .map((r) => ({ q: clip(r?.q, 300), a: clip(r?.a, 2000) }));
      const id = Date.now() + "-" + crypto.randomUUID().slice(0, 8);
      await store().setJSON("cv/" + id, { id, nom, tel, date: new Date().toISOString(), rep });
      const hook = process.env.DISCORD_WEBHOOK_URL;
      if (hook) {
        await fetch(hook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: `📄 Nouveau CV reçu : ${nom} (${tel})`, allowed_mentions: { parse: [] } }),
        }).catch(() => {});
      }
      return json({ ok: true });
    }
    if (m === "POST" && path === "/login") {
      const b = await req.json().catch(() => null);
      if (!process.env.ADMIN_PASSWORD) return json({ error: "ADMIN_PASSWORD n’est pas configuré sur Netlify." }, 500);
      if (!sameText(b?.password ?? "", process.env.ADMIN_PASSWORD)) return json({ error: "Mot de passe incorrect." }, 401);
      return json({ token: makeToken() });
    }

    // ---- admin ----
    if (path.startsWith("/admin/")) {
      if (!tokenOk(req)) return json({ error: "Session expirée, reconnectez-vous." }, 401);
      if (m === "GET" && path === "/admin/questions") return json(await getQuestions());
      if (m === "PUT" && path === "/admin/questions") {
        const b = await req.json().catch(() => null);
        if (!Array.isArray(b) || b.length > 50) return json({ error: "Liste invalide." }, 400);
        const list = b.map((q, i) => ({ id: clip(q?.id, 40) || "q" + Date.now() + i, t: clip(q?.t, 300), on: !!q?.on })).filter((q) => q.t);
        await store().setJSON("questions", list);
        return json(list);
      }
      if (m === "GET" && path === "/admin/cvs") {
        const { blobs } = await store().list({ prefix: "cv/" });
        const items = await Promise.all(blobs.slice(-200).map((x) => store().get(x.key, { type: "json" })));
        return json(items.filter(Boolean).sort((a, b) => (a.date < b.date ? 1 : -1)));
      }
      const del = path.match(/^\/admin\/cvs\/([\w-]+)$/);
      if (m === "DELETE" && del) {
        await store().delete("cv/" + del[1]);
        return json({ ok: true });
      }
    }
    return json({ error: "Introuvable." }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "Erreur serveur." }, 500);
  }
};

export const config = { path: "/api/*" };
