import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY,
    { auth: { persistSession: false } }
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- Login check ----------
export async function requireUser(req, res, next) {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) return res.status(401).json({ error: "Please log in." });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return res.status(401).json({ error: "Session expired. Please log in again." });
    req.user = data.user;
    next();
}

// ---------- Saving ----------
async function ensureConversation(userId, id, title) {
    if (!UUID_RE.test(id || "")) return false;
    const { data: existing } = await supabase.from("conversations").select("user_id").eq("id", id).maybeSingle();
    if (existing && existing.user_id !== userId) return false; // never touch someone else's chat
    if (existing) {
        await supabase.from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", id);
    } else {
        await supabase.from("conversations").insert({
            id, user_id: userId, title: String(title || "New conversation").slice(0, 80)
        });
    }
    return true;
}

async function insertRows(userId, conversationId, rows) {
    const { error } = await supabase.from("messages").insert(
        rows.map(r => ({ ...r, user_id: userId, conversation_id: conversationId }))
    );
    if (error) throw error;
}

export async function saveChatTurn(req, reply, model) {
    try {
        const { conversationId, title, message, regenerate } = req.body;
        if (!reply || !(await ensureConversation(req.user.id, conversationId, title))) return;

        if (regenerate) {
            // replace the previous AI answer instead of adding a duplicate question
            const { data: last } = await supabase.from("messages").select("id")
                .eq("conversation_id", conversationId).eq("user_id", req.user.id).eq("role", "ai")
                .order("created_at", { ascending: false }).limit(1);
            if (last?.[0]) await supabase.from("messages").delete().eq("id", last[0].id);
            await insertRows(req.user.id, conversationId, [{ role: "ai", text: reply, model }]);
        } else {
            const now = Date.now();
            await insertRows(req.user.id, conversationId, [
                { role: "user", text: message, created_at: new Date(now).toISOString() },
                { role: "ai", text: reply, model, created_at: new Date(now + 1).toISOString() }
            ]);
        }
    } catch (e) {
        console.error("saveChatTurn failed:", e.message);
    }
}

export async function saveImageTurn(req, dataUrl, finalPrompt) {
    try {
        const { conversationId, title, displayText } = req.body;
        if (!(await ensureConversation(req.user.id, conversationId, title))) return;

        const buf = Buffer.from(dataUrl.split(",")[1], "base64");
        const path = `${req.user.id}/${randomUUID()}.jpg`;
        const up = await supabase.storage.from("images").upload(path, buf, { contentType: "image/jpeg" });
        if (up.error) throw up.error;

        const now = Date.now();
        await insertRows(req.user.id, conversationId, [
            { role: "user", text: String(displayText || req.body.prompt).slice(0, 600), created_at: new Date(now).toISOString() },
            { role: "ai", text: `[Image generated: ${finalPrompt.slice(0, 300)}]`, image_path: path, created_at: new Date(now + 1).toISOString() }
        ]);
    } catch (e) {
        console.error("saveImageTurn failed:", e.message);
    }
}

async function signedUrl(path) {
    const { data } = await supabase.storage.from("images").createSignedUrl(path, 3600);
    return data?.signedUrl || null;
}

// ---------- API routes ----------
export function registerApiRoutes(app) {
    // remembers the training-consent choice made at signup
    app.post("/api/profile", requireUser, async (req, res) => {
        const consent = req.user.user_metadata?.training_consent === true;
        await supabase.from("profiles").upsert({ id: req.user.id, training_consent: consent });
        res.json({ ok: true });
    });

    app.get("/api/conversations", requireUser, async (req, res) => {
        const { data } = await supabase.from("conversations").select("id,title,updated_at")
            .eq("user_id", req.user.id).order("updated_at", { ascending: false }).limit(200);
        res.json(data || []);
    });

    app.get("/api/conversations/:id", requireUser, async (req, res) => {
        const { data } = await supabase.from("messages").select("role,text,image_path")
            .eq("conversation_id", req.params.id).eq("user_id", req.user.id)
            .order("created_at", { ascending: true });
        const rows = data || [];
        for (const m of rows) {
            if (m.image_path) m.image_url = await signedUrl(m.image_path);
            delete m.image_path;
        }
        res.json(rows);
    });

    app.delete("/api/conversations/:id", requireUser, async (req, res) => {
        const { data: imgs } = await supabase.from("messages").select("image_path")
            .eq("conversation_id", req.params.id).eq("user_id", req.user.id).not("image_path", "is", null);
        const paths = (imgs || []).map(i => i.image_path);
        if (paths.length) await supabase.storage.from("images").remove(paths);
        await supabase.from("conversations").delete().eq("id", req.params.id).eq("user_id", req.user.id);
        res.json({ ok: true });
    });

    app.delete("/api/conversations", requireUser, async (req, res) => {
        const { data: imgs } = await supabase.from("messages").select("image_path")
            .eq("user_id", req.user.id).not("image_path", "is", null);
        const paths = (imgs || []).map(i => i.image_path);
        if (paths.length) await supabase.storage.from("images").remove(paths);
        await supabase.from("conversations").delete().eq("user_id", req.user.id);
        res.json({ ok: true });
    });

    app.get("/api/memories", requireUser, async (req, res) => {
        const { data } = await supabase.from("memories").select("facts").eq("user_id", req.user.id).maybeSingle();
        res.json(data?.facts || []);
    });

    app.put("/api/memories", requireUser, async (req, res) => {
        const facts = (Array.isArray(req.body.facts) ? req.body.facts : [])
            .filter(f => typeof f === "string").slice(0, 30).map(f => f.slice(0, 300));
        await supabase.from("memories").upsert({ user_id: req.user.id, facts });
        res.json({ ok: true });
    });
}