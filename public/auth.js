// Load this BEFORE script.js, after the Supabase CDN script.
const SUPABASE_URL = "https://rsqfekaexdhuhgnwdnnt.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_2f0J3k157llKG07ybTWg2g_Wy3NDe5k"; // public key, safe in the browser
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

async function authFetch(url, opts = {}) {
    const { data } = await sb.auth.getSession();
    opts.headers = { ...(opts.headers || {}), Authorization: "Bearer " + (data.session?.access_token || "") };
    const res = await fetch(url, opts);
    if (res.status === 401) { await sb.auth.signOut(); location.reload(); }
    return res;
}

const jsonHeaders = { "Content-Type": "application/json" };

async function loadConversations() {
    try {
        const res = await authFetch("/api/conversations");
        const rows = await res.json();
        return rows.map(r => ({ id: r.id, title: r.title || "New conversation", messages: null }));
    } catch { return []; }
}
async function loadMessages(id) {
    try { return await (await authFetch("/api/conversations/" + id)).json(); } catch { return []; }
}
function deleteConversationOnServer(id) {
    authFetch("/api/conversations/" + id, { method: "DELETE" }).catch(() => {});
}
function deleteAllConversationsOnServer() {
    authFetch("/api/conversations", { method: "DELETE" }).catch(() => {});
}
async function loadMemories() {
    try { return await (await authFetch("/api/memories")).json(); } catch { return []; }
}
function persistMemories(facts) {
    authFetch("/api/memories", { method: "PUT", headers: jsonHeaders, body: JSON.stringify({ facts }) }).catch(() => {});
}

// ---------- Login / signup / guest screen ----------
function requireLogin() {
    return new Promise(async resolve => {
        const done = () => {
            authFetch("/api/profile", { method: "POST" }).catch(() => {});
            addLogoutButton();
            resolve();
        };

        const { data } = await sb.auth.getSession();
        if (data.session) return done();

        const css = document.createElement("style");
        css.textContent = `
        #auth-overlay{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:#0f1115;padding:16px}
        #auth-box{width:100%;max-width:380px;background:#1a1d24;border:1px solid #2b303b;border-radius:16px;padding:28px;color:#eee;font-family:inherit}
        #auth-box h2{margin:0 0 4px;font-size:22px}
        #auth-box p.sub{margin:0 0 18px;color:#9aa3b2;font-size:14px}
        #auth-box input[type=email],#auth-box input[type=password]{width:100%;box-sizing:border-box;padding:12px;margin-bottom:10px;border-radius:10px;border:1px solid #333a47;background:#10131a;color:#eee;font-size:15px}
        #auth-box button{width:100%;padding:12px;border-radius:10px;border:0;font-size:15px;cursor:pointer;margin-top:6px}
        #auth-primary{background:#6c8cff;color:#fff}
        #auth-guest{background:#2b303b;color:#eee}
        #auth-switch{background:none!important;color:#9aa3b2;font-size:13px}
        #auth-consent{display:flex;gap:8px;align-items:flex-start;font-size:12.5px;color:#9aa3b2;margin:4px 0 8px}
        #auth-msg{min-height:18px;font-size:13px;margin-top:8px}`;
        document.head.appendChild(css);

        const overlay = document.createElement("div");
        overlay.id = "auth-overlay";
        overlay.innerHTML = `
        <div id="auth-box">
          <h2>Naath AI</h2>
          <p class="sub" id="auth-sub">Log in to keep your chats and images.</p>
          <input id="auth-email" type="email" placeholder="Email" autocomplete="email">
          <input id="auth-pass" type="password" placeholder="Password (min 6 characters)" autocomplete="current-password">
          <label id="auth-consent">
            <input id="auth-consent-box" type="checkbox">
            <span>(Optional) Allow my chats and images to be used to improve Naath AI. Personal details are removed first.</span>
          </label>
          <button id="auth-primary">Log in</button>
          <button id="auth-guest">Continue as guest</button>
          <button id="auth-switch">No account? Create one</button>
          <div id="auth-msg" role="alert"></div>
        </div>`;
        document.body.appendChild(overlay);

        const $ = id => overlay.querySelector("#" + id);
        let signup = false;
        const msg = (t, ok) => {
            $("auth-msg").textContent = t;
            $("auth-msg").style.color = ok ? "#7be0a0" : "#ff8a8a";
        };
        const consent = () => $("auth-consent-box").checked;
        const finish = () => { overlay.remove(); done(); };

        $("auth-switch").onclick = () => {
            signup = !signup;
            $("auth-primary").textContent = signup ? "Create account" : "Log in";
            $("auth-switch").textContent = signup ? "Have an account? Log in" : "No account? Create one";
            $("auth-sub").textContent = signup
                ? "Create an account so you never lose your chats."
                : "Log in to keep your chats and images.";
            $("auth-pass").autocomplete = signup ? "new-password" : "current-password";
            msg("");
        };

        $("auth-primary").onclick = async () => {
            const email = $("auth-email").value.trim();
            const password = $("auth-pass").value;
            if (!email || password.length < 6) {
                return msg("Enter your email and a password of at least 6 characters.");
            }
            $("auth-primary").disabled = true;
            try {
                if (signup) {
                    const { data, error } = await sb.auth.signUp({
                        email, password,
                        options: { data: { training_consent: consent() } }
                    });
                    if (error) throw error;
                    if (!data.session) {
                        msg("Account created. Check your email to confirm, then log in.", true);
                        return;
                    }
                } else {
                    const { error } = await sb.auth.signInWithPassword({ email, password });
                    if (error) throw error;
                }
                finish();
            } catch (e) {
                msg(e.message || "Something went wrong.");
            } finally {
                $("auth-primary").disabled = false;
            }
        };

        $("auth-guest").onclick = async () => {
            $("auth-guest").disabled = true;
            try {
                const { error } = await sb.auth.signInAnonymously({
                    options: { data: { training_consent: consent() } }
                });
                if (error) throw error;
                finish();
            } catch (e) {
                msg(e.message || "Guest access is not available right now.");
            } finally {
                $("auth-guest").disabled = false;
            }
        };

        // Enter submits email/password only when typing in the fields
        overlay.addEventListener("keydown", e => {
            if (e.key === "Enter" && e.target.tagName === "INPUT") $("auth-primary").click();
        });
    });
}

function addLogoutButton() {
    const footer = document.querySelector(".sidebar-footer");
    if (!footer || document.getElementById("logout-btn")) return;
    const btn = document.createElement("button");
    btn.id = "logout-btn";
    btn.className = "memory-btn";
    btn.textContent = "🚪 Log out";
    btn.addEventListener("click", async () => {
        const { data } = await sb.auth.getUser();
        if (data?.user?.is_anonymous &&
            !confirm("You are using a guest account. If you log out, your chats cannot be recovered. Log out anyway?")) {
            return;
        }
        await sb.auth.signOut();
        localStorage.removeItem("naath_active_chat_id");
        location.reload();
    });
    footer.appendChild(btn);
}