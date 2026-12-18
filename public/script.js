const input = document.getElementById("user-input");
const sendButton = document.getElementById("send-btn");
const iconSend = sendButton.querySelector(".icon-send");
const iconStop = sendButton.querySelector(".icon-stop");
const chatBox = document.getElementById("chat-box");
const newChatButton = document.getElementById("new-chat");
const historyList = document.getElementById("history-list");
const searchInput = document.getElementById("search-chats");
const clearChatsBtn = document.getElementById("clear-chats-btn");
const chatTitleEl = document.getElementById("chat-title");
const sidebar = document.getElementById("sidebar");
const sidebarBackdrop = document.getElementById("sidebar-backdrop");
const toggleSidebarBtn = document.getElementById("toggle-sidebar-btn");
const closeSidebarBtn = document.getElementById("close-sidebar-btn");
const scrollBottomBtn = document.getElementById("scroll-bottom-btn");
const modelSelect = document.getElementById("model-select");
const sidebarModelLabel = document.getElementById("sidebar-model-label");

// IMAGE: Image button
const imageBtn = document.getElementById("image-btn");

// Memory UI
const memoryBtn = document.getElementById("memory-btn");
const memoryCountEl = document.getElementById("memory-count");
const memoryModal = document.getElementById("memory-modal");
const closeMemoryBtn = document.getElementById("close-memory-btn");
const memoryInput = document.getElementById("memory-input");
const addMemoryBtn = document.getElementById("add-memory-btn");
const memoryListEl = document.getElementById("memory-list");

const welcomeHTML = document.getElementById("welcome-screen").outerHTML;

// State (chats and memories now live in the database, loaded after login)
let conversations = [];
let memories = [];
let currentChat = null;
let abortController = null;
let isGenerating = false;

// IMAGE: state + constants
let isImageGenerating = false;
const IMAGE_CMD_RE = /^\/image(?:\s+([\s\S]*))?$/i;
const IMAGE_PLACEHOLDER_RE = /^\[Image generated: ([\s\S]*)\]$/;
const SAFE_IMAGE_RE = /^data:image\/(?:jpeg|png|webp);base64,/;
const IMAGE_TIMEOUT_MS = 90000;
const IMAGE_NETWORK_ERROR = "Could not reach the server. Please try again.";
const DOWNLOAD_ICON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
const defaultPlaceholder = input.placeholder;
let placeholderTimer = null;

// Restore selected model
const savedModel = localStorage.getItem("naath_model");
if (savedModel && Array.from(modelSelect.options).some(o => o.value === savedModel)) {
    modelSelect.value = savedModel;
}
sidebarModelLabel.textContent = modelSelect.options[modelSelect.selectedIndex].text;

modelSelect.addEventListener("change", () => {
    localStorage.setItem("naath_model", modelSelect.value);
    sidebarModelLabel.textContent = modelSelect.options[modelSelect.selectedIndex].text;
});

// Configure Marked
marked.setOptions({
    breaks: true,
    gfm: true
});

// ========================
// Memory Management
// ========================
function saveMemories() {
    persistMemories(memories);
    renderMemories();
}

function renderMemories() {
    memoryCountEl.textContent = memories.length;
    memoryListEl.innerHTML = "";

    if (memories.length === 0) {
        const empty = document.createElement("li");
        empty.className = "history-empty";
        empty.textContent = "No saved memories yet. Say \"remember that...\" in chat or add one above.";
        memoryListEl.appendChild(empty);
        return;
    }

    memories.forEach((fact, idx) => {
        const li = document.createElement("li");
        li.className = "memory-item";

        const span = document.createElement("span");
        span.textContent = fact;

        const del = document.createElement("button");
        del.title = "Remove memory";
        del.textContent = "✕";
        del.addEventListener("click", () => {
            memories.splice(idx, 1);
            saveMemories();
        });

        li.appendChild(span);
        li.appendChild(del);
        memoryListEl.appendChild(li);
    });
}

function maybeCaptureMemory(userText) {
    const rememberMatch = userText.match(/^(?:please\s+)?remember(?:\s+that)?\s+(.+)/i);
    if (rememberMatch && rememberMatch[1]) {
        const fact = rememberMatch[1].trim().replace(/[.!?]+$/, "");
        if (fact.length > 2 && !memories.includes(fact)) {
            memories.unshift(fact);
            if (memories.length > 30) memories.pop();
            saveMemories();
        }
        return;
    }

    const nameMatch = userText.match(/\bmy name is\s+([A-Za-z][A-Za-z0-9 _'-]{0,30})/i);
    if (nameMatch && nameMatch[1]) {
        const fact = `User's name is ${nameMatch[1].trim()}`;
        if (!memories.includes(fact)) {
            memories.unshift(fact);
            if (memories.length > 30) memories.pop();
            saveMemories();
        }
    }
}

// ========================
// Persistence & Sidebar
// ========================
// Chats are saved on the server after every turn. Only the active chat id is kept locally.
function saveChats() {
    if (currentChat) {
        localStorage.setItem("naath_active_chat_id", currentChat.id);
    } else {
        localStorage.removeItem("naath_active_chat_id");
    }
}

function updateTopbarTitle() {
    chatTitleEl.textContent = currentChat ? currentChat.title : "Naath AI";
}

function toggleSidebar() {
    if (window.innerWidth <= 768) {
        sidebar.classList.toggle("mobile-open");
        sidebarBackdrop.classList.toggle("visible");
    } else {
        sidebar.classList.toggle("collapsed");
    }
}

function closeMobileSidebar() {
    sidebar.classList.remove("mobile-open");
    sidebarBackdrop.classList.remove("visible");
}

function newChat() {
    if (isGenerating) stopGeneration();

    currentChat = {
        id: crypto.randomUUID(),
        title: "New conversation",
        messages: []
    };

    conversations.unshift(currentChat);
    chatBox.innerHTML = welcomeHTML;
    bindSuggestionCards();
    updateTopbarTitle();
    saveChats();
    renderHistory();
    closeMobileSidebar();
    input.focus();
}

function deleteChat(id, event) {
    event.stopPropagation();
    conversations = conversations.filter(chat => chat.id !== id);
    deleteConversationOnServer(id);

    if (currentChat && currentChat.id === id) {
        currentChat = null;
        chatBox.innerHTML = welcomeHTML;
        bindSuggestionCards();
        updateTopbarTitle();
    }
    saveChats();
    renderHistory();
}

function renderHistory() {
    const query = searchInput.value.trim().toLowerCase();
    historyList.innerHTML = "";

    const filtered = conversations.filter(chat =>
        chat.title.toLowerCase().includes(query)
    );

    if (filtered.length === 0) {
        const empty = document.createElement("div");
        empty.className = "history-empty";
        empty.textContent = query ? "No matching chats" : "No conversations yet";
        historyList.appendChild(empty);
        return;
    }

    filtered.forEach(chat => {
        const item = document.createElement("button");
        item.className = "history-item";
        if (currentChat && currentChat.id === chat.id) {
            item.classList.add("active");
        }

        const titleSpan = document.createElement("span");
        titleSpan.className = "history-item-title";
        titleSpan.textContent = chat.title;

        const delBtn = document.createElement("span");
        delBtn.className = "history-delete-btn";
        delBtn.title = "Delete chat";
        delBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`;
        delBtn.addEventListener("click", (e) => deleteChat(chat.id, e));

        item.appendChild(titleSpan);
        item.appendChild(delBtn);
        item.addEventListener("click", () => openChat(chat.id));

        historyList.appendChild(item);
    });
}

async function openChat(id) {
    if (isGenerating) stopGeneration();

    const found = conversations.find(chat => chat.id === id);
    if (!found) return;

    currentChat = found;
    saveChats();
    updateTopbarTitle();
    renderHistory();
    closeMobileSidebar();

    if (found.messages === null) {
        chatBox.innerHTML = "";
        found.messages = await loadMessages(id);
        if (currentChat !== found) return; // user switched chats meanwhile
    }

    if (found.messages.length === 0) {
        chatBox.innerHTML = welcomeHTML;
        bindSuggestionCards();
        return;
    }

    chatBox.innerHTML = "";
    found.messages.forEach((msg, index) => {
        const isLastAI = msg.role === "ai" && index === found.messages.length - 1
            && !msg.image_url && !IMAGE_PLACEHOLDER_RE.test(msg.text);
        displayMessage(msg.role, msg.text, isLastAI, msg.image_url);
    });
    scrollToBottom(false);
}

// ========================
// Markdown & Code Blocks
// ========================
function renderMarkdownInto(container, text) {
    container.innerHTML = DOMPurify.sanitize(marked.parse(text));

    container.querySelectorAll("pre code").forEach(codeEl => {
        if (window.hljs) {
            hljs.highlightElement(codeEl);
        }

        const pre = codeEl.parentElement;
        if (pre.parentElement.classList.contains("code-block-wrapper")) return;

        const langClass = Array.from(codeEl.classList).find(c => c.startsWith("language-"));
        const langName = langClass ? langClass.replace("language-", "") : "code";

        const wrapper = document.createElement("div");
        wrapper.className = "code-block-wrapper";

        const header = document.createElement("div");
        header.className = "code-block-header";

        const langLabel = document.createElement("span");
        langLabel.textContent = langName;

        const copyBtn = document.createElement("button");
        copyBtn.className = "copy-code-btn";
        copyBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;

        copyBtn.addEventListener("click", async () => {
            await navigator.clipboard.writeText(codeEl.textContent);
            copyBtn.textContent = "Copied!";
            setTimeout(() => {
                copyBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
            }, 1800);
        });

        header.appendChild(langLabel);
        header.appendChild(copyBtn);

        pre.parentNode.insertBefore(wrapper, pre);
        wrapper.appendChild(header);
        wrapper.appendChild(pre);
    });
}

function createActionBar(rawText, canRegenerate) {
    const actions = document.createElement("div");
    actions.className = "message-actions";

    const copyBtn = document.createElement("button");
    copyBtn.className = "action-btn";
    copyBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
    copyBtn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(rawText);
        copyBtn.textContent = "✓ Copied";
        setTimeout(() => {
            copyBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
        }, 1800);
    });
    actions.appendChild(copyBtn);

    if (canRegenerate) {
        const regenBtn = document.createElement("button");
        regenBtn.className = "action-btn";
        regenBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> Regenerate`;
        regenBtn.addEventListener("click", regenerateLastResponse);
        actions.appendChild(regenBtn);
    }

    return actions;
}

function displayMessage(role, text, canRegenerate = false, imageUrl = null) {
    const row = document.createElement("div");
    row.className = `message-row ${role}`;

    if (role === "user") {
        const bubble = document.createElement("div");
        bubble.className = "user-message";
        bubble.textContent = text;
        row.appendChild(bubble);
    } else {
        const avatar = document.createElement("div");
        avatar.className = "ai-avatar";
        avatar.innerHTML = `<span>✦</span>`;

        const wrapper = document.createElement("div");
        wrapper.className = "ai-message-wrapper";

        const msgDiv = document.createElement("div");
        msgDiv.className = "ai-message";

        // IMAGE: show the saved picture when the server gave a link, else a small note
        const savedImage = IMAGE_PLACEHOLDER_RE.exec(text);
        if (savedImage && imageUrl) {
            wrapper.appendChild(msgDiv);
            renderImageResult(msgDiv, wrapper, imageUrl, savedImage[1], false);
        } else if (savedImage) {
            msgDiv.appendChild(buildSavedImageNote(savedImage[1]));
            wrapper.appendChild(msgDiv);
        } else {
            renderMarkdownInto(msgDiv, text);
            wrapper.appendChild(msgDiv);
            wrapper.appendChild(createActionBar(text, canRegenerate));
        }

        row.appendChild(avatar);
        row.appendChild(wrapper);
    }

    chatBox.appendChild(row);
    return row;
}

// ========================
// Streaming & Messaging
// ========================
function setGeneratingState(active) {
    isGenerating = active;
    if (active) {
        sendButton.classList.add("streaming");
        sendButton.disabled = false;
        sendButton.title = "Stop generating";
        iconSend.classList.add("hidden");
        iconStop.classList.remove("hidden");
    } else {
        sendButton.classList.remove("streaming");
        iconSend.classList.remove("hidden");
        iconStop.classList.add("hidden");
        sendButton.title = "Send message";
        sendButton.disabled = input.value.trim().length === 0;
    }
    syncComposerButtons(); // IMAGE
}

function stopGeneration() {
    if (abortController) {
        abortController.abort();
        abortController = null;
    }
}

async function sendMessage(overrideText = null) {
    if (isGenerating) {
        stopGeneration();
        return;
    }
    if (isImageGenerating) return; // IMAGE: one thing at a time

    const message = (overrideText ?? input.value).trim();
    if (!message) return;

    // IMAGE: "/image <prompt>" command
    const imagePrompt = parseImageCommand(message);
    if (imagePrompt !== null) {
        await sendImageRequest(imagePrompt);
        return;
    }

    // IMAGE: plain request such as "create an image of a lion" (no button needed)
    const naturalImagePrompt = detectImageIntent(message);
    if (naturalImagePrompt !== null) {
        await sendImageRequest(naturalImagePrompt, message);
        return;
    }

    if (!currentChat) {
        currentChat = {
            id: crypto.randomUUID(),
            title: "New conversation",
            messages: []
        };
        conversations.unshift(currentChat);
    }

    const welcome = chatBox.querySelector(".welcome");
    if (welcome) welcome.remove();

    chatBox.querySelectorAll(".message-actions").forEach(bar => {
        const btns = bar.querySelectorAll(".action-btn");
        if (btns.length > 1) btns[1].remove();
    });

    input.value = "";
    autoResizeInput();

    currentChat.messages.push({ role: "user", text: message });
    if (currentChat.messages.length === 1) {
        currentChat.title = message.length > 36 ? message.slice(0, 36) + "…" : message;
        updateTopbarTitle();
    }

    displayMessage("user", message);
    saveChats();
    renderHistory();
    scrollToBottom(true);

    await streamAIResponse(message);
    extractMemory(message);
}

async function regenerateLastResponse() {
    if (isGenerating || isImageGenerating || !currentChat || currentChat.messages.length < 2) return;

    const lastMsg = currentChat.messages[currentChat.messages.length - 1];
    // IMAGE: never "regenerate" an image turn as a text reply
    if (lastMsg.role === "ai" && IMAGE_PLACEHOLDER_RE.test(lastMsg.text)) return;
    if (lastMsg.role === "ai") {
        currentChat.messages.pop();
        chatBox.lastElementChild?.remove();
    }

    const lastUserMsg = currentChat.messages[currentChat.messages.length - 1];
    if (!lastUserMsg || lastUserMsg.role !== "user") return;

    await streamAIResponse(lastUserMsg.text, true);
}

async function extractMemory(userText) {
    if (userText.length < 8) return;
    try {
        const res = await authFetch("/memory/extract", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                message: userText,
                memories: memories,
                model: modelSelect.value
            })
        });
        const { add = [], remove = [] } = await res.json();

        [...remove].sort((a, b) => b - a).forEach(i => {
            if (i >= 0 && i < memories.length) memories.splice(i, 1);
        });
        add.forEach(fact => {
            if (!memories.includes(fact)) memories.unshift(fact);
        });
        memories = memories.slice(0, 30);

        if (add.length || remove.length) saveMemories();
    } catch (e) {
        console.error("Memory extract failed", e);
    }
}

async function readErrorResponse(response) {
    const text = await response.text().catch(() => "");
    try {
        const json = JSON.parse(text);
        if (json.error) return json.error;
    } catch {
        // Not JSON
    }
    if (response.status === 404) {
        return `Endpoint not found (404). Make sure server.js is updated and restarted.`;
    }
    return text ? `HTTP ${response.status}: ${text.slice(0, 120)}` : `HTTP ${response.status} error`;
}

async function streamAIResponse(message, regenerate = false) {
    const row = document.createElement("div");
    row.className = "message-row ai";

    const avatar = document.createElement("div");
    avatar.className = "ai-avatar thinking";
    avatar.innerHTML = `<span>✦</span>`;

    const wrapper = document.createElement("div");
    wrapper.className = "ai-message-wrapper";

    const msgDiv = document.createElement("div");
    msgDiv.className = "ai-message";
    msgDiv.innerHTML = `
        <div class="typing-indicator" aria-label="Naath AI is thinking">
            <span class="typing-dot"></span>
            <span class="typing-dot"></span>
            <span class="typing-dot"></span>
        </div>
    `;

    wrapper.appendChild(msgDiv);
    row.appendChild(avatar);
    row.appendChild(wrapper);
    chatBox.appendChild(row);
    scrollToBottom(true);

    setGeneratingState(true);
    abortController = new AbortController();

    let fullText = "";

    // Only role and text are sent as history (never picture data), which keeps requests small.
    const requestPayload = JSON.stringify({
        message: message,
        history: currentChat.messages.slice(0, -1).map(m => ({ role: m.role, text: m.text })),
        memories: memories,
        model: modelSelect.value,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        location: userLocation,
        conversationId: currentChat.id,
        title: currentChat.title,
        regenerate
    });

    try {
        const response = await authFetch("/chat/stream", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: requestPayload,
            signal: abortController.signal
        });

        if (response.status === 404) {
            const fallbackRes = await authFetch("/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: requestPayload,
                signal: abortController.signal
            });

            if (!fallbackRes.ok) {
                throw new Error(await readErrorResponse(fallbackRes));
            }

            const data = await fallbackRes.json();
            fullText = data.reply || "";
            renderMarkdownInto(msgDiv, fullText);
            scrollToBottom(false);
        } else if (!response.ok) {
            throw new Error(await readErrorResponse(response));
        } else {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            while (true) {
                const { value, done } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop() || "";

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith("data: ")) continue;
                    const payload = trimmed.slice(6);
                    if (payload === "[DONE]") break;

                    try {
                        const parsed = JSON.parse(payload);
                        if (parsed.error) throw new Error(parsed.error);
                        if (parsed.text) {
                            fullText += parsed.text;
                            renderMarkdownInto(msgDiv, fullText);
                            if (isNearBottom()) scrollToBottom(false);
                        }
                    } catch (e) {
                        if (e.message !== "Unexpected end of JSON input") {
                            throw e;
                        }
                    }
                }
            }
        }

        avatar.classList.remove("thinking");
        if (fullText) {
            currentChat.messages.push({ role: "ai", text: fullText });
            wrapper.appendChild(createActionBar(fullText, true));
            saveChats();
        }
    } catch (error) {
        avatar.classList.remove("thinking");
        if (error.name === "AbortError") {
            if (fullText) {
                currentChat.messages.push({ role: "ai", text: fullText });
                wrapper.appendChild(createActionBar(fullText, true));
                saveChats();
            } else {
                msgDiv.innerHTML = `<span class="error-text">Generation stopped.</span>`;
            }
        } else {
            msgDiv.innerHTML = `<span class="error-text">${DOMPurify.sanitize(error.message)}</span>`;
            const retry = document.createElement("button");
            retry.className = "action-btn";
            retry.textContent = "↻ Try again";
            // Resend the same message with the same flag, so the server saves it correctly.
            retry.addEventListener("click", () => { row.remove(); streamAIResponse(message, regenerate); });
            wrapper.appendChild(retry);

            console.error(error);
        }
    } finally {
        abortController = null;
        setGeneratingState(false);
    }
}

// ========================
// IMAGE: Image generation
// ========================
function parseImageCommand(text) {
    const m = IMAGE_CMD_RE.exec(text.trim());
    return m ? (m[1] || "").trim() : null; // null = not an image command
}

// IMAGE-INTENT-START
// Recognises plain requests such as "create an image of a lion at sunset", so the Image
// button is not required. It only matches a clear request at the START of the message that
// names a picture "of" something. Questions like "how do I make an image slider?" stay
// normal chat. Returns the description, or null when the message is not an image request.
const IMAGE_NOUN = "(?:image|picture|photo|photograph|drawing|illustration|painting|artwork|portrait|sketch|poster|wallpaper)s?";
const IMAGE_OF = "(?:of|showing|depicting|featuring)";

// Your own trigger words. A message that STARTS with one of these (followed by a space and a
// description) makes an image. Example: "Thur lony" -> draws "lony".
const CUSTOM_IMAGE_TRIGGERS = [
    "Thur" // draw
];
const IMAGE_INTENT_PATTERNS = [
    // "create / generate / make / draw / show me ... an image of ..."
    new RegExp(
        "^(?:(?:please|pls|kindly)[\\s,]+)?" +
        "(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?" +
        "(?:create|generate|make|draw|paint|design|produce|render|show|give)\\s+(?:me\\s+)?" +
        "(?:an?\\s+|the\\s+|some\\s+)?(?:new\\s+)?" + IMAGE_NOUN + "\\s+" + IMAGE_OF + "\\s+([\\s\\S]+)$",
        "i"
    ),
    // "I want / I need / I'd like an image of ..."
    new RegExp(
        "^i(?:\\s+(?:want|need|would\\s+like)|['\u2019]d\\s+like)\\s+" +
        "(?:you\\s+to\\s+(?:create|generate|make|draw|paint|design)\\s+(?:me\\s+)?)?" +
        "(?:an?\\s+|the\\s+|some\\s+)?" + IMAGE_NOUN + "\\s+" + IMAGE_OF + "\\s+([\\s\\S]+)$",
        "i"
    )
];

function detectImageIntent(text) {
    const trimmed = (text || "").trim();
    if (trimmed.length > 600) return null; // long messages are normal chat

    const clean = trimmed.replace(/\s+/g, " ").normalize("NFC");
    const lower = clean.toLowerCase();
    for (const phrase of CUSTOM_IMAGE_TRIGGERS) {
        const p = phrase.toLowerCase().normalize("NFC").replace(/\s+/g, " ").trim();
        if (p && lower.startsWith(p + " ")) {
            const subject = clean.slice(p.length).trim().slice(0, 500);
            if (subject.length >= 3) return subject;
        }
    }
    for (const re of IMAGE_INTENT_PATTERNS) {
        const m = re.exec(trimmed);
        if (m && m[1]) {
            const subject = m[1].trim().slice(0, 500);
            if (subject.length >= 3) return subject;
        }
    }
    return null;
}
// IMAGE-INTENT-END

function syncComposerButtons() {
    imageBtn.disabled = isImageGenerating || isGenerating;
    if (!isGenerating) {
        sendButton.disabled = isImageGenerating || input.value.trim().length === 0;
    }
}

function setImageBusy(active) {
    isImageGenerating = active;
    imageBtn.classList.toggle("is-busy", active);
    imageBtn.setAttribute("aria-busy", String(active));
    syncComposerButtons();
}

function createAiRow(thinking = true) {
    const row = document.createElement("div");
    row.className = "message-row ai";

    const avatar = document.createElement("div");
    avatar.className = "ai-avatar" + (thinking ? " thinking" : "");
    avatar.innerHTML = `<span>✦</span>`; // static markup only

    const wrapper = document.createElement("div");
    wrapper.className = "ai-message-wrapper";

    const msgDiv = document.createElement("div");
    msgDiv.className = "ai-message";

    wrapper.appendChild(msgDiv);
    row.appendChild(avatar);
    row.appendChild(wrapper);
    chatBox.appendChild(row);
    return { row, avatar, wrapper, msgDiv };
}

function showLocalError(text) {
    const welcome = chatBox.querySelector(".welcome");
    if (welcome) welcome.remove();

    const { msgDiv } = createAiRow(false);
    const span = document.createElement("span");
    span.className = "error-text";
    span.textContent = text;
    msgDiv.appendChild(span);
    scrollToBottom(true);
}

function flashImageHint() {
    input.focus();
    input.placeholder = "Describe the picture you want (3–500 characters)…";
    clearTimeout(placeholderTimer);
    placeholderTimer = setTimeout(() => { input.placeholder = defaultPlaceholder; }, 3000);
}

function buildImageLoading() {
    const box = document.createElement("div");
    box.className = "image-loading";
    box.setAttribute("role", "status");

    const line = document.createElement("div");
    line.className = "image-loading-line";

    const spinner = document.createElement("span");
    spinner.className = "image-spinner";
    spinner.setAttribute("aria-hidden", "true");

    const label = document.createElement("span");
    label.textContent = "Creating your image...";

    line.appendChild(spinner);
    line.appendChild(label);

    const skeleton = document.createElement("div");
    skeleton.className = "image-skeleton";
    skeleton.setAttribute("aria-hidden", "true");

    box.appendChild(line);
    box.appendChild(skeleton);
    return box;
}

function buildSavedImageNote(prompt) {
    const note = document.createElement("div");
    note.className = "image-note";

    const line = document.createElement("span");
    line.textContent = "🖼️ Image created (not kept after reload)";

    const cap = document.createElement("p");
    cap.className = "image-caption";
    cap.textContent = prompt;

    note.appendChild(line);
    note.appendChild(cap);
    return note;
}

function renderImageResult(msgDiv, wrapper, dataUrl, finalPrompt, stickToBottom) {
    msgDiv.replaceChildren();

    const figure = document.createElement("figure");
    figure.className = "image-result";

    const img = document.createElement("img");
    img.className = "generated-image";
    img.alt = finalPrompt;
    img.decoding = "async";
    img.addEventListener("load", () => { if (stickToBottom) scrollToBottom(false); });
    img.src = dataUrl;

    const caption = document.createElement("figcaption");
    caption.className = "image-caption";
    caption.textContent = finalPrompt;

    figure.appendChild(img);
    figure.appendChild(caption);
    msgDiv.appendChild(figure);

    const actions = document.createElement("div");
    actions.className = "image-actions";

    const link = document.createElement("a");
    link.className = "action-btn image-download";
    link.href = dataUrl;
    link.download = "naath-image.jpg";
    link.innerHTML = DOWNLOAD_ICON; // static markup only
    link.appendChild(document.createTextNode(" Download"));

    actions.appendChild(link);
    wrapper.appendChild(actions);
}

function showImageError(ctx, message) {
    const { row, wrapper, msgDiv, prompt, chat, userText } = ctx;

    msgDiv.replaceChildren();
    const span = document.createElement("span");
    span.className = "error-text";
    span.textContent = message;
    msgDiv.appendChild(span);

    if (currentChat === chat) {
        const retry = document.createElement("button");
        retry.className = "action-btn";
        retry.textContent = "↻ Try again";
        retry.addEventListener("click", () => {
            if (isImageGenerating || isGenerating || currentChat !== chat) return;
            row.remove();
            generateImage(prompt, chat, userText);
        });
        wrapper.appendChild(retry);
    }
}

async function generateImage(prompt, chat, userText) {
    if (isImageGenerating) return; // ignore duplicate clicks
    setImageBusy(true);

    const { row, avatar, wrapper, msgDiv } = createAiRow(true);
    msgDiv.appendChild(buildImageLoading());
    scrollToBottom(true);

    const ctx = { row, wrapper, msgDiv, prompt, chat, userText };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);

    try {
        let response;
        try {
            response = await authFetch("/image", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    prompt: prompt,
                    enhance: true,
                    conversationId: chat.id,
                    title: chat.title,
                    displayText: userText
                }),
                signal: controller.signal
            });
        } catch (netErr) {
            console.error(netErr);
            showImageError(ctx, IMAGE_NETWORK_ERROR);
            return;
        }

        let data = null;
        try { data = await response.json(); } catch { data = null; }

        if (!response.ok) {
            const msg = data && typeof data.error === "string" && data.error
                ? data.error
                : `Image request failed (HTTP ${response.status}).`;
            showImageError(ctx, msg);
            return;
        }

        if (!data || typeof data.image !== "string" || !SAFE_IMAGE_RE.test(data.image)) {
            showImageError(ctx, "The server did not return a valid image. Please try again.");
            return;
        }

        const finalPrompt = typeof data.prompt === "string" && data.prompt ? data.prompt : prompt;
        const stick = isNearBottom();
        renderImageResult(msgDiv, wrapper, data.image, finalPrompt, stick);

        // The picture itself is saved on the server. Here it is kept in memory only
        // (never sent back as chat history), so the chat shows it until you reload.
        chat.messages.push({
            role: "ai",
            text: `[Image generated: ${finalPrompt.slice(0, 300)}]`,
            image_url: data.image
        });
        saveChats();
    } finally {
        clearTimeout(timer);
        avatar.classList.remove("thinking");
        setImageBusy(false);
    }
}

async function sendImageRequest(rawPrompt, displayText = null) {
    if (isImageGenerating || isGenerating) return;

    const prompt = (rawPrompt || "").trim();

    if (!prompt) {
        if (input.value.trim()) {
            showLocalError("Add a description after /image, for example: /image a lion at sunset");
        } else {
            flashImageHint();
        }
        return;
    }
    if (prompt.length < 3 || prompt.length > 500) {
        showLocalError(`Image descriptions must be 3 to 500 characters (yours is ${prompt.length}).`);
        return;
    }

    if (!currentChat) {
        currentChat = {
            id: crypto.randomUUID(),
            title: "New conversation",
            messages: []
        };
        conversations.unshift(currentChat);
    }
    const chat = currentChat;

    const welcome = chatBox.querySelector(".welcome");
    if (welcome) welcome.remove();

    chatBox.querySelectorAll(".message-actions").forEach(bar => {
        const btns = bar.querySelectorAll(".action-btn");
        if (btns.length > 1) btns[1].remove();
    });

    input.value = "";
    autoResizeInput();

    const userText = displayText ? displayText.trim().slice(0, 600) : "/image " + prompt;
    chat.messages.push({ role: "user", text: userText });
    if (chat.messages.length === 1) {
        chat.title = userText.length > 36 ? userText.slice(0, 36) + "…" : userText;
        updateTopbarTitle();
    }

    displayMessage("user", userText);
    saveChats();
    renderHistory();
    scrollToBottom(true);

    await generateImage(prompt, chat, userText);
}

// ========================
// Helpers & Events
// ========================
function autoResizeInput() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
    syncComposerButtons(); // IMAGE (replaces the direct sendButton.disabled update)
}

function isNearBottom() {
    return chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 120;
}

function scrollToBottom(smooth = true) {
    chatBox.scrollTo({
        top: chatBox.scrollHeight,
        behavior: smooth ? "smooth" : "auto"
    });
}

function bindSuggestionCards() {
    chatBox.querySelectorAll(".suggestion-card").forEach(card => {
        card.addEventListener("click", () => {
            const prompt = card.getAttribute("data-prompt");
            if (prompt) sendMessage(prompt);
        });
    });
}

chatBox.addEventListener("scroll", () => {
    if (isNearBottom()) {
        scrollBottomBtn.classList.add("hidden");
    } else {
        scrollBottomBtn.classList.remove("hidden");
    }
});

scrollBottomBtn.addEventListener("click", () => scrollToBottom(true));
sendButton.addEventListener("click", () => sendMessage());

// IMAGE: Image button (strips a leading "/image" if the user typed it)
imageBtn.addEventListener("click", () => {
    if (isImageGenerating || isGenerating) return;
    const text = input.value.trim();
    const cmdPrompt = parseImageCommand(text);
    const naturalPrompt = cmdPrompt === null ? detectImageIntent(text) : null;
    sendImageRequest(cmdPrompt !== null ? cmdPrompt : (naturalPrompt ?? text));
});

newChatButton.addEventListener("click", newChat);
searchInput.addEventListener("input", renderHistory);
toggleSidebarBtn.addEventListener("click", toggleSidebar);
closeSidebarBtn.addEventListener("click", closeMobileSidebar);
sidebarBackdrop.addEventListener("click", closeMobileSidebar);

clearChatsBtn.addEventListener("click", () => {
    if (conversations.length === 0) return;
    conversations = [];
    deleteAllConversationsOnServer();
    currentChat = null;
    saveChats();
    renderHistory();
    chatBox.innerHTML = welcomeHTML;
    bindSuggestionCards();
    updateTopbarTitle();
});

// Memory modal events
memoryBtn.addEventListener("click", () => {
    renderMemories();
    memoryModal.classList.remove("hidden");
    memoryInput.focus();
});

closeMemoryBtn.addEventListener("click", () => {
    memoryModal.classList.add("hidden");
});

memoryModal.addEventListener("click", (e) => {
    if (e.target === memoryModal) memoryModal.classList.add("hidden");
});

addMemoryBtn.addEventListener("click", () => {
    const val = memoryInput.value.trim();
    if (!val) return;
    if (!memories.includes(val)) {
        memories.unshift(val);
        saveMemories();
    }
    memoryInput.value = "";
});

memoryInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addMemoryBtn.click();
});

input.addEventListener("input", autoResizeInput);
input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
    }
});

// Initialize: log in first, then load memories and chats from the database
sendButton.disabled = true;
syncComposerButtons();

(async function init() {
    await requireLogin();
    memories = await loadMemories();
    renderMemories();
    conversations = await loadConversations();
    renderHistory();
    bindSuggestionCards();
    const savedActiveId = localStorage.getItem("naath_active_chat_id");
    if (savedActiveId && conversations.some(c => c.id === savedActiveId)) {
        await openChat(savedActiveId);
    }
})();

/* ---------- Share my location (optional) ---------- */
let userLocation = null;
try { userLocation = JSON.parse(localStorage.getItem("naath_location") || "null"); } catch { userLocation = null; }

(function setupLocationButton() {
    const footer = document.querySelector(".sidebar-footer");
    if (!footer) return;

    const btn = document.createElement("button");
    btn.className = "memory-btn";
    btn.innerHTML = "<span></span>";
    const label = btn.querySelector("span");
    label.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

    const show = text => { label.textContent = text; };
    const refresh = () => show(
        userLocation
            ? "📍 " + [userLocation.city, userLocation.country].filter(Boolean).join(", ") + " (tap to remove)"
            : "📍 Share my location"
    );

    btn.addEventListener("click", () => {
        if (userLocation) {
            userLocation = null;
            localStorage.removeItem("naath_location");
            refresh();
            return;
        }
        if (!navigator.geolocation) { show("📍 Not supported by this browser"); return; }
        show("📍 Finding…");
        navigator.geolocation.getCurrentPosition(async pos => {
            try {
                const { latitude, longitude } = pos.coords;
                const res = await fetch(
                    "https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=" +
                    latitude + "&longitude=" + longitude + "&localityLanguage=en"
                );
                const d = await res.json();
                const loc = {
                    city: d.city || d.locality || "",
                    region: d.principalSubdivision || "",
                    country: d.countryName || ""
                };
                if (!loc.city && !loc.region && !loc.country) throw new Error("empty");
                userLocation = loc;
                localStorage.setItem("naath_location", JSON.stringify(loc));
                refresh();
            } catch {
                show("📍 Could not find your place");
            }
        }, () => show("📍 Permission denied"), { timeout: 10000, maximumAge: 600000 });
    });

    footer.insertBefore(btn, footer.firstChild);
    refresh();
})();