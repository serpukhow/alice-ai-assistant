const state = {
  config: null,
  session: null,
  profile: null,
  currentView: "chat",
  conversationId: null,
  chatCategory: "personal",
  groupMessageIds: new Set(),
  groupChatLoading: false,
  groupChatPollTimer: null,
  busy: false
};

const $ = id => document.getElementById(id);
const MIC_ICON = '<svg viewBox="0 0 96 96" aria-hidden="true"><rect x="34" y="13" width="28" height="48" rx="14"></rect><path d="M22 48v4a26 26 0 0 0 52 0v-4M48 78v8M29 86h38"></path></svg>';

function setMessage(id, text, tone = "error") {
  const node = $(id);
  if (!node) return;
  node.textContent = text || "";
  node.dataset.tone = tone;
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => node.classList.remove("show"), 2600);
}

const SESSION_STORAGE_KEY = "familyAssistantSession";
const SESSION_DB_NAME = "family-assistant-auth";
const SESSION_DB_STORE = "sessions";

function sessionDbRequest(mode, value) {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB недоступна"));
      return;
    }
    const opening = indexedDB.open(SESSION_DB_NAME, 1);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      if (!db.objectStoreNames.contains(SESSION_DB_STORE)) {
        db.createObjectStore(SESSION_DB_STORE);
      }
    };
    opening.onerror = () => reject(opening.error || new Error("Не удалось открыть хранилище сессии"));
    opening.onsuccess = () => {
      const db = opening.result;
      let transaction;
      try {
        transaction = db.transaction(SESSION_DB_STORE, mode === "get" ? "readonly" : "readwrite");
        const store = transaction.objectStore(SESSION_DB_STORE);
        const request = mode === "get"
          ? store.get("current")
          : mode === "put"
            ? store.put(value, "current")
            : store.delete("current");
        let result;
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error || new Error("Ошибка хранилища сессии"));
        transaction.oncomplete = () => {
          db.close();
          resolve(result);
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error || new Error("Не удалось сохранить сессию"));
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error || new Error("Операция сессии отменена"));
        };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

async function saveSession(value) {
  state.session = value;
  if (!value) {
    try { localStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
    try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
    try { await sessionDbRequest("delete"); } catch {}
    return true;
  }

  const serialized = JSON.stringify(value);
  let persistent = false;

  try {
    localStorage.setItem(SESSION_STORAGE_KEY, serialized);
    persistent = true;
  } catch {
    // IndexedDB is the second durable storage option.
  }

  try {
    await sessionDbRequest("put", value);
    persistent = true;
  } catch {
    // Keep a temporary copy only when neither durable store is available.
  }

  if (persistent) {
    try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
    return true;
  }

  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, serialized);
    return false;
  } catch {
    throw new Error("Браузер не разрешил сохранить вход. Проверь настройки приватности браузера.");
  }
}

async function readSession() {
  const candidates = [];
  const addCandidate = (value, priority) => {
    if (value?.access_token && value?.refresh_token) {
      candidates.push({
        value,
        expiresAt: Number(value.expires_at || 0),
        priority
      });
    }
  };

  try {
    const stored = localStorage.getItem(SESSION_STORAGE_KEY);
    if (stored) addCandidate(JSON.parse(stored), 2);
  } catch {
    // Continue with the other stores.
  }

  try {
    addCandidate(await sessionDbRequest("get"), 3);
  } catch {
    // IndexedDB may be unavailable in private browsing.
  }

  try {
    const stored = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (stored) addCandidate(JSON.parse(stored), 1);
  } catch {
    // sessionStorage may also be blocked.
  }

  candidates.sort((a, b) => a.expiresAt - b.expiresAt || a.priority - b.priority);
  const value = candidates.length ? candidates[candidates.length - 1].value : null;

  if (value) {
    try { localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(value)); } catch {}
  }
  return value;
}

// Keep tabs on the same origin in sync when a login, refresh, or sign-out happens.
window.addEventListener("storage", event => {
  if (event.key !== SESSION_STORAGE_KEY) return;

  if (!event.newValue) {
    if (state.session) {
      state.session = null;
      showAuth();
    }
    return;
  }

  try {
    const next = JSON.parse(event.newValue);
    if (!next?.access_token || !next?.refresh_token) return;
    const currentExpiry = Number(state.session?.expires_at || 0);
    if (Number(next.expires_at || 0) >= currentExpiry) state.session = next;
  } catch {
    // Ignore malformed cross-tab storage events.
  }
});

async function loadConfig() {
  const response = await fetch("/api/family/config", { cache: "no-store" });
  if (!response.ok) throw new Error("Не удалось загрузить конфигурацию приложения.");
  state.config = await response.json();

  if (!state.config.authReady) {
    setMessage(
      "auth-message",
      "Сервис авторизации временно недоступен. Попробуй позже."
    );
    $("auth-submit").disabled = true;
  } else if (!state.config.passwordLoginReady) {
    setMessage(
      "auth-message",
      "Вход временно недоступен. Обратись к владельцу приложения."
    );
    $("auth-submit").disabled = true;
  } else {
    $("auth-submit").disabled = false;
  }
  $("provider-label").textContent = "Gemini + Cloudflare";
}

async function supabaseAuth(path, payload) {
  if (!state.config?.authReady) {
    throw new Error("Сервис авторизации временно недоступен. Попробуй позже.");
  }
  const response = await fetch(state.config.supabaseUrl + "/auth/v1/" + path, {
    method: "POST",
    headers: {
      apikey: state.config.supabasePublishableKey,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.msg || data.message || data.error_description || "Ошибка авторизации.");
    error.statusCode = response.status;
    error.authCode = data.error || data.code || "";
    throw error;
  }
  return data;
}

function sessionFromAuth(data) {
  if (!data?.access_token) return null;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: data.token_type || "bearer",
    expires_at: data.expires_at || Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600)
  };
}

function isInvalidRefreshToken(error) {
  const details = (String(error?.authCode || "") + " " + String(error?.message || "")).toLowerCase();
  return [400, 401].includes(Number(error?.statusCode)) &&
    /(refresh|token|grant|session|expired|invalid|not found)/.test(details);
}

let refreshInFlight = null;

async function refreshSession(expectedRefreshToken = state.session?.refresh_token) {
  if (refreshInFlight) return refreshInFlight;

  const rotateOrReuseSession = async () => {
    const stored = await readSession();
    const candidates = [state.session, stored].filter(session =>
      session?.access_token && session?.refresh_token
    );
    candidates.sort((a, b) =>
      Number(a.expires_at || 0) - Number(b.expires_at || 0)
    );
    const latest = candidates.length ? candidates[candidates.length - 1] : null;

    if (latest?.refresh_token && latest.refresh_token !== expectedRefreshToken &&
        Number(latest.expires_at || 0) > Math.floor(Date.now() / 1000) + 60) {
      state.session = latest;
      return latest;
    }

    if (!latest?.refresh_token) {
      const error = new Error("Сохранённая сессия не содержит ключ обновления.");
      error.sessionInvalid = true;
      throw error;
    }

    state.session = latest;
    const response = await fetch("/api/family/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: latest.refresh_token }),
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Не удалось обновить сохранённый вход.");
      error.statusCode = response.status;
      error.authCode = data.code || "";
      error.sessionInvalid = data.sessionInvalid === true;
      throw error;
    }

    const next = sessionFromAuth(data);
    if (!next) throw new Error("Не удалось обновить сессию.");
    await saveSession(next);
    return next;
  };

  const run = () => {
    if (navigator.locks?.request) {
      return navigator.locks.request("family-assistant-session-refresh", rotateOrReuseSession);
    }
    return rotateOrReuseSession();
  };

  refreshInFlight = run().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function getValidSession() {
  if (!state.session) state.session = await readSession();
  if (!state.session) throw new Error("Сначала войди в аккаунт.");
  if (Number(state.session.expires_at || 0) <= Math.floor(Date.now() / 1000) + 60) {
    try {
      await refreshSession(state.session.refresh_token);
    } catch (error) {
      if (error.sessionInvalid || isInvalidRefreshToken(error)) {
        // Keep the persisted session as a recovery record until a new login succeeds.
        state.session = null;
        showAuth();
      }
      throw error;
    }
  }
  return state.session;
}

async function api(path, options = {}) {
  let session = await getValidSession();
  const send = currentSession => fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + currentSession.access_token,
      ...(options.headers || {})
    },
    cache: "no-store"
  });

  let response = await send(session);
  let data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    try {
      session = await refreshSession(session.refresh_token);
      response = await send(session);
      data = await response.json().catch(() => ({}));
    } catch (error) {
      if (error.sessionInvalid || isInvalidRefreshToken(error)) {
        // Do not erase the stored session before the user completes a fresh login.
        state.session = null;
        showAuth();
        throw new Error("Сохранённая сессия больше не действует. Войди по номеру и паролю.");
      }
      // A temporary network or Supabase outage must never erase a valid saved session.
      throw new Error("Не удалось восстановить сохранённый вход. Проверь подключение и попробуй ещё раз.");
    }
    if (response.status === 401) {
      // Preserve the saved value until a successful manual login replaces it.
      state.session = null;
      showAuth();
      throw new Error("Сохранённая сессия больше не действует. Войди по номеру и паролю.");
    }
  }

  if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос.");
  return data;
}

function hideBootScreen() {
  $("boot-view").classList.add("hidden");
}

function showAuth() {
  hideBootScreen();
  $("auth-view").classList.remove("hidden");
  $("setup-view").classList.add("hidden");
  $("workspace-view").classList.add("hidden");
}

function showSetup() {
  hideBootScreen();
  $("auth-view").classList.add("hidden");
  $("setup-view").classList.remove("hidden");
  $("workspace-view").classList.add("hidden");
}

function showWorkspace() {
  hideBootScreen();
  $("auth-view").classList.add("hidden");
  $("setup-view").classList.add("hidden");
  $("workspace-view").classList.remove("hidden");
  renderProfile();
}

function renderProfile() {
  const member = state.profile?.membership;
  const name = member?.display_name || "Участник семьи";
  $("profile-name").textContent = name;
  $("profile-avatar").textContent = name.trim().slice(0, 1).toUpperCase() || "С";
  $("profile-role").textContent = member?.role === "owner" ? "Владелец семьи" : "Участник семьи";
  $("family-title").textContent = state.profile?.family?.name || "Наша семья";
  const memberCount = state.profile?.members?.length || 0;
  $("member-count").textContent = memberCount + " из 4 участников";
  const canInvite = member?.role === "owner" && memberCount < 4;
  $("invite-panel").classList.toggle("hidden", !canInvite);
  const limitNote = $("family-limit-note");
  if (limitNote) limitNote.classList.toggle("hidden", memberCount < 4);

  const list = $("member-list");
  list.replaceChildren();
  (state.profile?.members || []).forEach(person => {
    const row = document.createElement("div");
    row.className = "member-row";
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = (person.display_name || "?").slice(0, 1).toUpperCase();
    const meta = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = person.display_name;
    const sub = document.createElement("span");
    sub.textContent = person.role === "owner" ? "Владелец" : "Участник";
    meta.append(strong, sub);
    row.append(avatar, meta);
    list.append(row);
  });
}

async function enterWithProfile(profile) {
  state.profile = profile;
  if (!profile.family) {
    showSetup();
    return;
  }
  showWorkspace();
  try {
    await openChatSpace("personal", true);
  } catch (error) {
    console.warn("Chat list could not be loaded during startup.", error);
    toast("Не удалось загрузить список диалогов. Попробуй обновить страницу.");
  }
  try {
    await syncPushSubscription();
  } catch (error) {
    console.info("Push subscription sync is temporarily unavailable.");
  }
  try {
    await updatePushButton();
  } catch (error) {
    console.info("Push notification status is temporarily unavailable.");
  }
  const requestedView = new URLSearchParams(window.location.search).get("view");
  if (requestedView === "group-chat") showView("group-chat");
}

async function afterLogin() {
  const profile = await api("/api/family/profile");
  await enterWithProfile(profile);
}

function isDigits(value) {
  return value.length > 0 && [...value].every(char => char >= "0" && char <= "9");
}

function normalizePhone(value) {
  let phone = String(value || "").trim();
  for (const separator of [" ", "\t", "(", ")", "-", "."]) {
    phone = phone.replaceAll(separator, "");
  }
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (!phone.startsWith("+")) {
    if (phone.length === 11 && phone[0] === "8" && isDigits(phone)) {
      phone = "+7" + phone.slice(1);
    } else if (phone.length === 11 && phone[0] === "7" && isDigits(phone)) {
      phone = "+" + phone;
    } else if (phone.length === 10 && isDigits(phone)) {
      phone = "+7" + phone;
    }
  }
  const digits = phone.startsWith("+") ? phone.slice(1) : "";
  if (!phone.startsWith("+") || digits.length < 8 || digits.length > 15 ||
      digits[0] === "0" || !isDigits(digits)) {
    throw new Error("Укажи номер в международном формате, например +7 900 000-00-00.");
  }
  return "+" + digits;
}

$("auth-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("auth-submit");
  button.disabled = true;

  try {
    const phone = normalizePhone($("auth-phone").value);
    const password = $("auth-password").value;
    setMessage("auth-message", "Проверяем номер и пароль...", "info");

    const response = await fetch("/api/family/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, password }),
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Не удалось войти. Проверь номер и пароль.");
    }

    const session = sessionFromAuth(data);
    if (!session) {
      throw new Error("Supabase не вернул сессию. Проверь настройки авторизации.");
    }

    const persistentSession = await saveSession(session);
    $("auth-password").value = "";
    await afterLogin();
    if (!persistentSession) {
      toast("Вход выполнен, но браузер не сохранил его для следующего запуска.");
    }
  } catch (error) {
    setMessage("auth-message", error.message || "Не удалось войти в семейный помощник.", "error");
  } finally {
    button.disabled = false;
  }
});

$("create-family-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  setMessage("setup-message", "Создаём семейное пространство...", "info");
  try {
    await api("/api/family/profile", {
      method: "POST",
      body: JSON.stringify({
        action: "create-family",
        name: $("family-name").value.trim(),
        displayName: $("create-display-name").value.trim()
      })
    });
    state.profile = await api("/api/family/profile");
    showWorkspace();
    newChat();
    toast("Семейное пространство создано");
  } catch (error) {
    setMessage("setup-message", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("join-family-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  setMessage("setup-message", "Подключаем к семье...", "info");
  try {
    await api("/api/family/profile", {
      method: "POST",
      body: JSON.stringify({
        action: "join-family",
        code: $("invite-code").value.trim(),
        displayName: $("join-display-name").value.trim()
      })
    });
    state.profile = await api("/api/family/profile");
    showWorkspace();
    newChat();
    toast("Ты присоединился к семье");
  } catch (error) {
    setMessage("setup-message", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

function addMessage(role, text, meta = "") {
  const welcome = $("welcome-card");
  if (welcome) welcome.remove();

  const wrapper = document.createElement("article");
  wrapper.className = "message " + role;
  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  bubble.textContent = text;
  wrapper.append(bubble);

  if (meta) {
    const caption = document.createElement("div");
    caption.className = "message-meta";
    caption.textContent = meta;
    wrapper.append(caption);
  }

  $("chat-messages").append(wrapper);
  $("chat-messages").scrollTop = $("chat-messages").scrollHeight;
  return wrapper;
}

function renderWelcome() {
  const holder = document.createElement("div");
  holder.className = "welcome-card";
  holder.id = "welcome-card";
  const icon = document.createElement("div");
  icon.className = "welcome-icon";
  icon.textContent = "✦";
  const title = document.createElement("h2");
  title.textContent = "Рад тебя видеть";
  const paragraph = document.createElement("p");
  paragraph.textContent = "Можно просто поговорить, задать вопрос или вместе разобраться с уроками.";
  const suggestions = document.createElement("div");
  suggestions.className = "suggestions";
  [
    ["Познакомиться", "Давай просто познакомимся и немного поболтаем."],
    ["Помощь с уроками", "Помоги мне разобраться с домашним заданием."],
    ["Составить план", "Помоги составить план на неделю."]
  ].forEach(([label, prompt]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      $("chat-input").value = prompt;
      $("chat-input").focus();
    });
    suggestions.append(button);
  });
  holder.append(icon, title, paragraph, suggestions);
  $("chat-messages").append(holder);
}

function conversationStorageKey(category = state.chatCategory) {
  return "familyAssistantConversation:" + (category === "work" ? "work" : "personal");
}

function storeConversationId(id, category = state.chatCategory) {
  const key = conversationStorageKey(category);
  if (id) localStorage.setItem(key, id);
  else localStorage.removeItem(key);
  if (category !== "work") {
    if (id) localStorage.setItem("familyAssistantConversation", id);
    else localStorage.removeItem("familyAssistantConversation");
  }
}

async function openChatSpace(category, restoreSaved = true) {
  if (state.busy) {
    toast("Сначала дождись завершения ответа помощника.");
    return;
  }
  if (liveVoice.active) await stopLiveVoice({ persist: true, quiet: true });
  state.chatCategory = category === "work" ? "work" : "personal";
  $("conversation-heading-label").textContent =
    state.chatCategory === "work" ? "РАБОЧИЕ И УЧЕБНЫЕ ДИАЛОГИ" : "МОИ ДИАЛОГИ";
  const view = state.chatCategory === "work" ? "work" : "chat";
  state.conversationId = null;
  $("chat-messages").replaceChildren();
  renderWelcome();
  $("chat-agent-label").textContent = "Семейный помощник";
  showView(view);
  await loadConversationList();

  const savedId = restoreSaved
    ? (localStorage.getItem(conversationStorageKey()) ||
      (state.chatCategory === "personal" ? localStorage.getItem("familyAssistantConversation") : null))
    : null;
  if (savedId) {
    try {
      await openConversation(savedId);
      return;
    } catch {
      storeConversationId(null);
    }
  }
  newChat();
}

async function newChat() {
  if (liveVoice.active) await stopLiveVoice({ persist: true, quiet: true });
  state.conversationId = null;
  storeConversationId(null);
  $("chat-messages").replaceChildren();
  renderWelcome();
  $("chat-agent-label").textContent = "Семейный помощник";
  document.querySelectorAll(".conversation-item").forEach(item => item.classList.remove("active"));
  showView(state.chatCategory === "work" ? "work" : "chat");
  $("chat-input").focus();
}

async function loadConversationList() {
  const data = await api("/api/family/chat?category=" + encodeURIComponent(state.chatCategory));
  const list = $("conversation-list");
  list.replaceChildren();
  (data.conversations || []).forEach(conversation => {
    const row = document.createElement("div");
    row.className = "conversation-row";

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "conversation-item";
    openButton.textContent = conversation.title || "Новый разговор";
    openButton.dataset.id = conversation.id;
    if (conversation.id === state.conversationId) openButton.classList.add("active");
    openButton.addEventListener("click", () => openConversation(conversation.id));

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "conversation-delete";
    deleteButton.textContent = "×";
    deleteButton.title = "Удалить диалог";
    deleteButton.setAttribute(
      "aria-label",
      "Удалить диалог: " + (conversation.title || "Новый разговор")
    );
    deleteButton.disabled = state.busy;
    deleteButton.addEventListener("click", () => {
      deleteConversation(conversation.id, conversation.title || "Новый разговор");
    });

    row.append(openButton, deleteButton);
    list.append(row);
  });
}

async function deleteConversation(id, title) {
  if (state.busy) {
    toast("Сначала дождись завершения ответа помощника.");
    return;
  }

  const safeTitle = String(title || "Новый разговор").slice(0, 100);
  const confirmed = window.confirm(
    "Удалить диалог «" + safeTitle + "» и все его сообщения? " +
    "Сохранённые факты в разделе «Моя память» останутся. Это действие нельзя отменить."
  );
  if (!confirmed) return;

  const wasCurrent = state.conversationId === id;
  try {
    await api("/api/family/chat?conversationId=" + encodeURIComponent(id), {
      method: "DELETE"
    });

    if (wasCurrent) {
      state.conversationId = null;
      storeConversationId(null);
      $("chat-messages").replaceChildren();
      renderWelcome();
      $("chat-agent-label").textContent = "Семейный помощник";
    }

    await loadConversationList();
    if (wasCurrent) showView(state.chatCategory === "work" ? "work" : "chat");
    toast("Диалог удалён");
  } catch (error) {
    toast(error.message || "Не удалось удалить диалог.");
  }
}

async function openConversation(id) {
  const data = await api("/api/family/chat?conversationId=" + encodeURIComponent(id));
  state.conversationId = data.conversation.id;
  state.chatCategory = data.conversation.category === "work" ? "work" : "personal";
  storeConversationId(state.conversationId, state.chatCategory);
  $("chat-messages").replaceChildren();
  if (!data.messages?.length) renderWelcome();
  (data.messages || []).forEach(item => {
    addMessage(item.role === "user" ? "user" : "assistant", item.content);
  });
  $("chat-agent-label").textContent = labelForAgent(data.conversation.mode);
  await loadConversationList();
  showView(state.chatCategory === "work" ? "work" : "chat");
}

function appendGroupMessage(message) {
  const container = $("group-chat-messages");
  const ownMessage = message.user_id === state.profile?.user?.id;
  const item = document.createElement("article");
  item.className = "group-message" + (ownMessage ? " own" : "");

  const header = document.createElement("div");
  header.className = "group-message-header";
  const sender = document.createElement("strong");
  sender.textContent = ownMessage ? "Вы" : (message.sender_name || "Участник семьи");
  const time = document.createElement("time");
  const timestamp = new Date(message.created_at);
  time.textContent = Number.isNaN(timestamp.getTime())
    ? ""
    : timestamp.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  header.append(sender, time);

  const bubble = document.createElement("div");
  bubble.className = "group-message-bubble";
  bubble.textContent = message.content || "";
  item.append(header, bubble);
  container.append(item);
}

async function loadGroupMessages({ reset = false, silent = false } = {}) {
  if (state.groupChatLoading) return;
  const container = $("group-chat-messages");
  if (!container) return;
  const wasNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 100;
  state.groupChatLoading = true;

  try {
    const data = await api("/api/family/group-chat");
    if (reset) {
      container.replaceChildren();
      state.groupMessageIds.clear();
    }

    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (!messages.length && state.groupMessageIds.size === 0) {
      const empty = document.createElement("p");
      empty.className = "group-chat-empty";
      empty.textContent = "Пока здесь нет сообщений. Напиши первым — сообщение увидят все участники семьи.";
      container.replaceChildren(empty);
      return;
    }

    for (const message of messages) {
      if (!message?.id || state.groupMessageIds.has(message.id)) continue;
      container.querySelector(".group-chat-empty")?.remove();
      appendGroupMessage(message);
      state.groupMessageIds.add(message.id);
    }

    if (reset || wasNearBottom) container.scrollTop = container.scrollHeight;
  } catch (error) {
    if (!silent) {
      container.replaceChildren();
      const message = document.createElement("p");
      message.className = "group-chat-empty error";
      message.textContent = error.message || "Не удалось загрузить семейный чат.";
      container.append(message);
    }
  } finally {
    state.groupChatLoading = false;
  }
}

$("group-chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("group-chat-input");
  const message = input.value.trim();
  if (!message) return;

  const button = $("group-chat-send");
  button.disabled = true;
  try {
    await api("/api/family/group-chat", {
      method: "POST",
      body: JSON.stringify({ message })
    });
    input.value = "";
    input.style.height = "auto";
    await loadGroupMessages();
  } catch (error) {
    toast(error.message || "Не удалось отправить сообщение.");
  } finally {
    button.disabled = false;
    input.focus();
  }
});

$("group-chat-input").addEventListener("input", event => {
  event.target.style.height = "auto";
  event.target.style.height = Math.min(event.target.scrollHeight, 140) + "px";
});

function decodePushPublicKey(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}

async function updatePushButton() {
  const button = $("push-toggle");
  if (!button) return;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    button.textContent = "Уведомления недоступны";
    button.disabled = true;
    return;
  }
  if (!state.config?.pushReady || !state.config?.webPushPublicKey) {
    button.textContent = "Уведомления не настроены";
    button.disabled = true;
    return;
  }
  if (Notification.permission === "denied") {
    button.textContent = "Разреши уведомления в браузере";
    button.disabled = true;
    return;
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    button.textContent = subscription ? "Отключить уведомления" : "Включить уведомления";
    button.disabled = false;
  } catch {
    button.textContent = "Не удалось проверить уведомления";
    button.disabled = true;
  }
}

async function syncPushSubscription() {
  if (!state.config?.pushReady || !("Notification" in window) ||
      Notification.permission !== "granted" || !("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  await api("/api/family/push-subscriptions", {
    method: "POST",
    body: JSON.stringify({ subscription: subscription.toJSON() })
  });
}

async function togglePushNotifications() {
  const button = $("push-toggle");
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    if (!("Notification" in window) || !("PushManager" in window) ||
        !("serviceWorker" in navigator) || !state.config?.webPushPublicKey) {
      throw new Error("Уведомления не поддерживаются или ещё не настроены.");
    }

    if (Notification.permission === "denied") {
      throw new Error("Разреши уведомления для приложения в настройках браузера.");
    }

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();

    if (subscription) {
      const endpoint = subscription.endpoint;
      await api("/api/family/push-subscriptions", {
        method: "DELETE",
        body: JSON.stringify({ endpoint })
      });
      await subscription.unsubscribe();
      toast("Уведомления отключены");
    } else {
      let permission = Notification.permission;
      if (permission === "default") permission = await Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error("Чтобы получать сообщения, разреши уведомления в браузере.");
      }
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodePushPublicKey(state.config.webPushPublicKey)
      });
      try {
        await api("/api/family/push-subscriptions", {
          method: "POST",
          body: JSON.stringify({ subscription: subscription.toJSON() })
        });
      } catch (error) {
        await subscription.unsubscribe().catch(() => {});
        throw error;
      }
      toast("Уведомления о сообщениях включены");
    }
  } catch (error) {
    toast(error.message || "Не удалось изменить настройки уведомлений.");
  } finally {
    await updatePushButton();
  }
}

$("push-toggle")?.addEventListener("click", togglePushNotifications);

function labelForAgent(mode) {
  return ({
    auto: "Автоматический выбор помощника",
    general: "Семейный помощник",
    tutor: "Помощник по учёбе",
    planner: "Планировщик"
  })[mode] || "Семейный помощник";
}

let sileroAudioContext=null;
const VOICE_SAMPLE_TEXT="Здравствуйте! Я ваш семейный помощник. Рад вас слышать. Чем могу помочь?";
let selectedSileroVoiceName="Айгуль";
function prepareSpeechOutput(){try{const Audio=window.AudioContext||window.webkitAudioContext;if(Audio&&(!sileroAudioContext||sileroAudioContext.state==="closed"))sileroAudioContext=new Audio();if(sileroAudioContext?.state==="suspended")void sileroAudioContext.resume().catch(()=>{});}catch(error){console.warn("Audio initialization failed:",error?.message||"unknown error");}}
async function requestVoiceAudio(text,voice,preview=false){let session=await getValidSession();const send=current=>fetch("/api/family/config",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json",Authorization:"Bearer "+current.access_token},body:JSON.stringify({action:"silero-preview",text,voice,preview})});let response=await send(session);if(response.status===401){session=await refreshSession(session.refresh_token);response=await send(session);}if(!response.ok){let data={};try{data=await response.json();}catch{}throw new Error(data.error||"Не удалось подготовить голос.");}return response.blob();}
async function playVoiceBlob(blob){const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)throw new Error("Браузер не поддерживает воспроизведение звука.");if(!sileroAudioContext||sileroAudioContext.state==="closed")sileroAudioContext=new Audio();if(sileroAudioContext.state==="suspended")await sileroAudioContext.resume();const buffer=await sileroAudioContext.decodeAudioData((await blob.arrayBuffer()).slice(0));const source=sileroAudioContext.createBufferSource();source.buffer=buffer;source.connect(sileroAudioContext.destination);await new Promise((resolve,reject)=>{source.onended=resolve;try{source.start(0);}catch(error){reject(error);}});}
async function speakAnswer(text){if(!text)return;try{const voice=$("silero-voice-select")?.value||"ru_roman";const parts=String(text).match(/[^.!?…]+[.!?…]?/g)||[String(text)];for(const part of parts.filter(x=>x.trim()).slice(0,12)){const blob=await requestVoiceAudio(part.trim().slice(0,900),voice,false);await playVoiceBlob(blob);}}catch(error){console.error("Server Silero TTS failed:",error?.message||"unknown error");$("voice-status-title").textContent="Не удалось включить голос "+selectedSileroVoiceName;$("voice-status-text").textContent=error?.message||"Проверь подключение и попробуй ещё раз.";}}
async function setupSileroVoiceSelect(){const select=$("silero-voice-select"),list=$("voice-preview-list");if(!select||!list)return;try{const response=await fetch("/family/silero/voices.json",{cache:"force-cache"});if(!response.ok)throw new Error("Список голосов недоступен.");const voices=await response.json(),saved=localStorage.getItem("familyAssistantSileroVoice")||"ru_aigul";select.replaceChildren();list.replaceChildren();for(const [id,name,gender] of voices){const option=document.createElement("option");option.value=id;option.textContent=name;select.append(option);const row=document.createElement("div");row.className="voice-preview-row";const choice=document.createElement("label");choice.className="voice-preview-choice";const radio=document.createElement("input");radio.type="radio";radio.name="family-silero-voice";radio.value=id;radio.checked=id===saved;radio.addEventListener("change",()=>{select.value=id;selectedSileroVoiceName=name;try{localStorage.setItem("familyAssistantSileroVoice",id);}catch{}$("voice-selected-label").textContent="Выбран голос: "+name;});const nameNode=document.createElement("span");nameNode.className="voice-preview-name";nameNode.textContent=name;const genderNode=document.createElement("span");genderNode.className="voice-preview-gender";genderNode.textContent=gender==="female"?"Женский":"Мужской";choice.append(radio,nameNode,genderNode);const play=document.createElement("button");play.type="button";play.className="voice-preview-play";play.textContent="▶ Слушать";play.addEventListener("click",async()=>{if(play.disabled)return;prepareSpeechOutput();const label=play.textContent;play.disabled=true;play.textContent="Готовлю…";try{const blob=await requestVoiceAudio(VOICE_SAMPLE_TEXT,id,true);await playVoiceBlob(blob);}catch(error){$("voice-status-title").textContent="Не удалось воспроизвести "+name;$("voice-status-text").textContent=error.message||"Попробуй ещё раз.";}finally{play.disabled=false;play.textContent=label;}});row.append(choice,play);list.append(row);}const selected=voices.find(v=>v[0]===saved)||voices[0];select.value=selected[0];selectedSileroVoiceName=selected[1];const selectedRadio=list.querySelector('input[value="'+selected[0]+'"]');if(selectedRadio)selectedRadio.checked=true;try{localStorage.setItem("familyAssistantSileroVoice",selected[0]);}catch{}$("voice-selected-label").textContent="Выбран голос: "+selected[1];}catch(error){list.innerHTML='<p class="voice-preview-loading">Не удалось загрузить список голосов.</p>';$("voice-status-text").textContent=error.message||"Попробуй обновить страницу.";}}
void setupSileroVoiceSelect();

async function sendChatMessage(rawMessage) {
  if (state.busy) return;
  const message = String(rawMessage || "").trim();
  if (!message) return;

  state.busy = true;
  $("send-button").disabled = true;
  $("voice-mic-button").disabled = true;
  if ($("voice-status-title")) $("voice-status-title").textContent = "Готовлю ответ…";
  addMessage("user", message);
  const typing = addMessage("assistant", "Думаю…", "Помощник");
  typing.classList.add("typing");

  try {
    const data = await api("/api/family/chat", {
      method: "POST",
      body: JSON.stringify({
        message,
        conversationId: state.conversationId,
        category: state.chatCategory,
        mode: $("agent-mode").value
      })
    });
    typing.remove();
    state.conversationId = data.conversationId;
    storeConversationId(state.conversationId, state.chatCategory);
    addMessage("assistant", data.answer, data.agent?.label || "Помощник");
    $("chat-agent-label").textContent = data.agent?.label || "Семейный помощник";
    if (state.conversationMode === "voice") speakAnswer(data.answer);
    if ($("voice-status-title")) $("voice-status-title").textContent = "Ответ готов";
    if ($("voice-status-text")) $("voice-status-text").textContent = "Можешь задать следующий вопрос.";
    await loadConversationList();
    if (data.memoryExtractionScheduled) console.info("Automatic memory review scheduled.");
  } catch (error) {
    typing.remove();
    addMessage("assistant", error.message || "Не удалось получить ответ.", "Система");
    if ($("voice-status-title")) $("voice-status-title").textContent = "Не получилось ответить";
    if ($("voice-status-text")) $("voice-status-text").textContent = error.message || "Попробуй ещё раз.";
  } finally {
    state.busy = false;
    $("send-button").disabled = false;
    $("voice-mic-button").disabled = false;
    if (state.conversationMode !== "voice") $("chat-input").focus();
  }
}

$("chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("chat-input");
  const message = input.value.trim();
  if (!message || state.busy) return;
  input.value = "";
  input.style.height = "auto";
  await sendChatMessage(message);
});

state.conversationMode = "text";
let voiceRecognition = null;
let voiceFinalText = "";
let voiceRecorder = null;
let voiceStream = null;
let voiceChunks = [];
let voiceHoldActive = false;
let voiceHoldStartPromise = null;

const liveVoice = {
  active: false,
  socket: null,
  token: "",
  tokenExpiresAt: 0,
  resumeHandle: "",
  reconnectAttempts: 0,
  stream: null,
  audioContext: null,
  inputSource: null,
  processor: null,
  silentGain: null,
  playbackAt: 0,
  outputSources: [],
  currentUserText: "",
  currentAssistantText: "",
  saving: false
};

function appendTranscript(current, addition) {
  const part = String(addition || "").trim();
  if (!part) return current;
  return current ? current + " " + part : part;
}

function clearLivePlayback() {
  liveVoice.outputSources.forEach(source => {
    try { source.stop(); } catch { /* Audio may already have ended. */ }
  });
  liveVoice.outputSources = [];
  if (liveVoice.audioContext) {
    liveVoice.playbackAt = liveVoice.audioContext.currentTime;
  }
  $("voice-orb").classList.remove("speaking");
}

function playLiveAudio(base64Audio) {
  const context = liveVoice.audioContext;
  if (!context || !base64Audio) return;
  try {
    const binary = atob(base64Audio);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const view = new DataView(bytes.buffer);
    const sampleCount = Math.floor(bytes.length / 2);
    if (!sampleCount) return;

    const buffer = context.createBuffer(1, sampleCount, 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startAt = Math.max(context.currentTime + 0.025, liveVoice.playbackAt || 0);
    liveVoice.playbackAt = startAt + buffer.duration;
    liveVoice.outputSources.push(source);
    source.onended = () => {
      liveVoice.outputSources = liveVoice.outputSources.filter(item => item !== source);
      if (!liveVoice.outputSources.length) $("voice-orb").classList.remove("speaking");
    };
    $("voice-orb").classList.add("speaking");
    source.start(startAt);
  } catch (error) {
    console.warn("Live audio playback failed:", error?.name || "Error");
  }
}

function pcm16Base64(input, inputRate) {
  const ratio = inputRate / 16000;
  const outputLength = Math.floor(input.length / ratio);
  if (!outputLength) return "";
  const bytes = new Uint8Array(outputLength * 2);
  const view = new DataView(bytes.buffer);

  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const fraction = position - left;
    let sample = input[left] * (1 - fraction) + input[right] * fraction;
    sample = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }

  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function persistLiveTurn() {
  if (liveVoice.saving) return;
  const userText = liveVoice.currentUserText.trim();
  const assistantText = liveVoice.currentAssistantText.trim();
  if (!userText || !assistantText) return;

  liveVoice.currentUserText = "";
  liveVoice.currentAssistantText = "";
  liveVoice.saving = true;

  try {
    await api("/api/family/live-turn", {
      method: "POST",
      body: JSON.stringify({
        conversationId: state.conversationId,
        userText,
        assistantText
      })
    });
    addMessage("user", userText);
    addMessage("assistant", assistantText, $("chat-agent-label").textContent || "Помощник");
    await loadConversationList();
  } catch (error) {
    addMessage("user", userText);
    addMessage("assistant", assistantText, $("chat-agent-label").textContent || "Помощник");
    toast("Реплики показаны, но не удалось сохранить их в истории: " + (error.message || "ошибка"));
  } finally {
    liveVoice.saving = false;
  }
}

function handleLiveMessage(message) {
  if (message.sessionResumptionUpdate?.resumable && message.sessionResumptionUpdate?.newHandle) {
    liveVoice.resumeHandle = message.sessionResumptionUpdate.newHandle;
  }
  if (message.goAway && liveVoice.socket?.readyState === WebSocket.OPEN) {
    // The session resume handle is used when Google closes this connection.
    window.setTimeout(() => {
      if (liveVoice.active && liveVoice.socket?.readyState === WebSocket.OPEN) {
        liveVoice.socket.close(1000, "Session resumption");
      }
    }, 100);
  }

  const content = message.serverContent;
  if (!content) return;

  if (content.inputTranscription?.text) {
    liveVoice.currentUserText = appendTranscript(
      liveVoice.currentUserText,
      content.inputTranscription.text
    );
    $("voice-status-text").textContent = liveVoice.currentUserText.slice(-420);
  }
  if (content.outputTranscription?.text) {
    liveVoice.currentAssistantText = appendTranscript(
      liveVoice.currentAssistantText,
      content.outputTranscription.text
    );
  }
  if (content.interrupted) clearLivePlayback();

  for (const part of content.modelTurn?.parts || []) {
    if (part.inlineData?.data && String(part.inlineData.mimeType || "").startsWith("audio/")) {
      playLiveAudio(part.inlineData.data);
    }
  }

  if (content.turnComplete) {
    void persistLiveTurn();
    $("voice-status-title").textContent = "Слушаю";
    $("voice-status-text").textContent = "Можешь продолжать. Перебивать помощника можно в любой момент.";
  }
}

function connectLiveSocket(resume = false) {
  return new Promise((resolve, reject) => {
    const url = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=" +
      encodeURIComponent(liveVoice.token);
    const socket = new WebSocket(url);
    liveVoice.socket = socket;
    let setupComplete = false;
    let settled = false;

    const setupConfig = {
      responseModalities: ["AUDIO"],
      systemInstruction: {
        parts: [{
          text: liveVoice.systemInstruction
        }]
      },
      inputAudioTranscription: { languageCodes: ["ru-RU"] },
      outputAudioTranscription: {},
      sessionResumption: resume && liveVoice.resumeHandle
        ? { handle: liveVoice.resumeHandle }
        : {},
      contextWindowCompression: { slidingWindow: {} },
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: "Aoede" }
        }
      }
    };

    socket.onopen = () => {
      socket.send(JSON.stringify({
        setup: {
          model: "models/gemini-3.8-live",
          ...setupConfig
        }
      }));
    };

    socket.onmessage = event => {
      let message;
      try {
        message = JSON.parse(typeof event.data === "string" ? event.data : "");
      } catch {
        return;
      }
      if (message.setupComplete && !setupComplete) {
        setupComplete = true;
        liveVoice.reconnectAttempts = 0;
        if (!settled) {
          settled = true;
          resolve();
        }
      }
      if (message.error) {
        const description = message.error.message || "Gemini Live API вернул ошибку.";
        if (!setupComplete && !settled) {
          settled = true;
          reject(new Error(description));
        } else {
          $("voice-status-title").textContent = "Проблема соединения";
          $("voice-status-text").textContent = description;
        }
      }
      handleLiveMessage(message);
    };

    socket.onerror = () => {
      if (!setupComplete && !settled) {
        settled = true;
        reject(new Error("Не удалось подключиться к голосовому сервису."));
      }
    };

    socket.onclose = () => {
      if (liveVoice.socket === socket) liveVoice.socket = null;
      if (!liveVoice.active) return;
      if (!setupComplete && !settled) {
        settled = true;
        reject(new Error("Голосовое соединение закрылось до начала разговора."));
        return;
      }

      if (
        liveVoice.resumeHandle &&
        liveVoice.tokenExpiresAt > Date.now() + 10000 &&
        liveVoice.reconnectAttempts < 3
      ) {
        liveVoice.reconnectAttempts += 1;
        $("voice-status-title").textContent = "Восстанавливаю связь…";
        window.setTimeout(() => {
          if (liveVoice.active) {
            connectLiveSocket(true).catch(error => {
              $("voice-status-title").textContent = "Соединение прервано";
              $("voice-status-text").textContent = error.message || "Нажми на микрофон, чтобы начать заново.";
              void stopLiveVoice({ persist: true });
            });
          }
        }, 700);
      } else {
        $("voice-status-title").textContent = "Соединение завершено";
        $("voice-status-text").textContent = "Сеанс закончился. Нажми на микрофон, чтобы начать новый разговор.";
        void stopLiveVoice({ persist: true });
      }
    };
  });
}

async function startLiveAudioCapture() {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    throw new Error("Этот браузер не поддерживает потоковый звук. Попробуй обновить браузер.");
  }

  liveVoice.stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });

  liveVoice.audioContext = new AudioContext();
  await liveVoice.audioContext.resume();

  liveVoice.inputSource = liveVoice.audioContext.createMediaStreamSource(liveVoice.stream);
  liveVoice.processor = liveVoice.audioContext.createScriptProcessor(4096, 1, 1);
  liveVoice.silentGain = liveVoice.audioContext.createGain();
  liveVoice.silentGain.gain.value = 0;

  liveVoice.processor.onaudioprocess = event => {
    const socket = liveVoice.socket;
    if (!liveVoice.active || !socket || socket.readyState !== WebSocket.OPEN) return;
    const data = pcm16Base64(event.inputBuffer.getChannelData(0), liveVoice.audioContext.sampleRate);
    if (!data) return;
    socket.send(JSON.stringify({
      realtimeInput: {
        audio: { data, mimeType: "audio/pcm;rate=16000" }
      }
    }));
  };

  liveVoice.inputSource.connect(liveVoice.processor);
  liveVoice.processor.connect(liveVoice.silentGain);
  liveVoice.silentGain.connect(liveVoice.audioContext.destination);
}

async function startLiveVoice() {
  if (liveVoice.active || state.busy) return;
  const consent = window.confirm(
    "Голосовой диалог передаёт аудио в Google Gemini для обработки. " +
    "На бесплатном уровне Google может использовать отправленные данные для улучшения продуктов; " +
    "на платном уровне данные не используются таким образом. Продолжить?"
  );
  if (!consent) return;

  liveVoice.active = true;
  liveVoice.currentUserText = "";
  liveVoice.currentAssistantText = "";
  liveVoice.resumeHandle = "";
  liveVoice.reconnectAttempts = 0;
  $("voice-mic-button").disabled = true;
  $("voice-status-title").textContent = "Подключаю голосовой диалог…";
  $("voice-status-text").textContent = "Запрашиваю защищённое соединение.";

  try {
    await startLiveAudioCapture();
    const data = await api("/api/family/live-token", {
      method: "POST",
      body: JSON.stringify({
        conversationId: state.conversationId,
        category: state.chatCategory,
        mode: $("agent-mode").value
      })
    });
    if (!data.token || !data.conversationId || !data.systemInstruction) {
      throw new Error("Сервис не подготовил голосовую сессию.");
    }

    liveVoice.token = data.token;
    liveVoice.tokenExpiresAt = Date.parse(data.expiresAt || "") || (Date.now() + 25 * 60 * 1000);
    liveVoice.systemInstruction = data.systemInstruction;
    state.conversationId = data.conversationId;
    storeConversationId(state.conversationId, state.chatCategory);
    await loadConversationList();

    await connectLiveSocket(false);
    $("voice-orb").classList.add("listening");
    $("voice-mic-button").classList.add("live-active");
    $("voice-mic-button").textContent = "■";
    $("voice-mic-button").setAttribute("aria-label", "Завершить голосовой диалог");
    $("voice-stop-button").disabled = false;
    $("voice-stop-button").textContent = "Завершить разговор";
    $("voice-status-title").textContent = "Слушаю";
    $("voice-status-text").textContent = "Говори свободно. Можно перебивать помощника.";
  } catch (error) {
    $("voice-status-title").textContent = "Не удалось подключиться";
    $("voice-status-text").textContent = error.message || "Попробуй ещё раз.";
    await stopLiveVoice({ persist: false, quiet: true });
  } finally {
    $("voice-mic-button").disabled = false;
  }
}

async function stopLiveVoice(options = {}) {
  const shouldPersist = options.persist !== false;
  liveVoice.active = false;
  if (shouldPersist) await persistLiveTurn();

  const socket = liveVoice.socket;
  liveVoice.socket = null;
  if (socket && socket.readyState < WebSocket.CLOSING) {
    try { socket.close(1000, "User ended voice session"); } catch { /* Already closed. */ }
  }

  clearLivePlayback();
  if (liveVoice.processor) {
    liveVoice.processor.onaudioprocess = null;
    try { liveVoice.processor.disconnect(); } catch {}
  }
  if (liveVoice.inputSource) {
    try { liveVoice.inputSource.disconnect(); } catch {}
  }
  if (liveVoice.silentGain) {
    try { liveVoice.silentGain.disconnect(); } catch {}
  }
  if (liveVoice.stream) {
    liveVoice.stream.getTracks().forEach(track => track.stop());
  }
  if (liveVoice.audioContext) {
    try { await liveVoice.audioContext.close(); } catch {}
  }

  liveVoice.stream = null;
  liveVoice.audioContext = null;
  liveVoice.inputSource = null;
  liveVoice.processor = null;
  liveVoice.silentGain = null;
  liveVoice.token = "";
  liveVoice.tokenExpiresAt = 0;
  liveVoice.resumeHandle = "";
  liveVoice.reconnectAttempts = 0;
  $("voice-orb").classList.remove("listening", "speaking");
  $("voice-mic-button").classList.remove("live-active");
  $("voice-mic-button").innerHTML = MIC_ICON;
  $("voice-mic-button").setAttribute("aria-label", "Начать голосовой диалог");
  $("voice-stop-button").disabled = true;
  $("voice-stop-button").textContent = "Остановить";
  if (!options.quiet) {
    $("voice-status-title").textContent = "Голосовой диалог завершён";
    $("voice-status-text").textContent = "История разговора сохранена. Можно продолжить текстом или начать новый голосовой разговор.";
  }
}

window.addEventListener("pagehide", () => {
  if (liveVoice.active) void stopLiveVoice({ persist: false, quiet: true });
});

function setConversationMode(mode) {
  state.conversationMode = mode;
  const voice = mode === "voice";
  $("chat-view").classList.toggle("voice-mode", voice);
  $("text-mode-button").classList.toggle("active", !voice);
  $("voice-mode-button").classList.toggle("active", voice);
  $("text-mode-button").setAttribute("aria-pressed", String(!voice));
  $("voice-mode-button").setAttribute("aria-pressed", String(voice));
  $("voice-panel").classList.toggle("hidden", !voice);
  $("chat-form").classList.toggle("voice-active", voice);
  if (!voice) {
    if (liveVoice.active) void stopLiveVoice({ persist: true, quiet: true });
    voiceFinalText = "";
    if (voiceRecognition) {
      voiceRecognition.onend = null;
      try { voiceRecognition.stop(); } catch { /* recognition may already be stopped */ }
      voiceRecognition = null;
    }
    if (voiceRecorder?.state === "recording") stopVoiceRecognition();
    $("voice-orb").classList.remove("listening");
    $("voice-mic-button").innerHTML = MIC_ICON;
    $("voice-stop-button").disabled = true;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  } else {
    $("voice-status-title").textContent = "Голосовой режим";
    $("voice-status-text").textContent = "Нажми и удерживай большую кнопку, говори, затем отпусти — текст отправится помощнику.";
    $("voice-support-note").textContent = "Речь распознаётся Cloudflare Whisper. Ответ озвучивает локальная модель Silero — системный голос iPhone не используется.";
  }
}

function stopVoiceRecognition() {
  if (voiceRecognition) {
    try { voiceRecognition.stop(); } catch { /* recognition may already be stopped */ }
  }
  if (voiceRecorder && voiceRecorder.state !== "inactive") {
    voiceRecorder.stop();
  } else {
    if (voiceStream) voiceStream.getTracks().forEach(track => track.stop());
    voiceStream = null;
  }
  $("voice-orb").classList.remove("listening");
  $("voice-mic-button").innerHTML = MIC_ICON;
  $("voice-stop-button").disabled = true;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать запись."));
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.readAsDataURL(blob);
  });
}

async function startRecordedVoice() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    throw new Error("Запись голоса не поддерживается этим браузером. Обнови браузер или используй текстовый чат.");
  }
  voiceStream = await navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation: true, noiseSuppression: true, autoGainControl: true
  }});
  const candidates = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
  const mimeType = candidates.find(type => MediaRecorder.isTypeSupported?.(type));
  voiceChunks = [];
  voiceRecorder = mimeType
    ? new MediaRecorder(voiceStream, { mimeType })
    : new MediaRecorder(voiceStream);
  voiceRecorder.ondataavailable = event => {
    if (event.data?.size) voiceChunks.push(event.data);
  };
  voiceRecorder.onerror = () => {
    $("voice-status-title").textContent = "Ошибка записи";
    $("voice-status-text").textContent = "Не удалось записать голос. Проверь разрешение на микрофон.";
    stopVoiceRecognition();
  };
  voiceRecorder.onstop = async () => {
    const blob = new Blob(voiceChunks, { type: voiceRecorder?.mimeType || mimeType || "audio/mp4" });
    if (voiceStream) voiceStream.getTracks().forEach(track => track.stop());
    voiceStream = null;
    voiceRecorder = null;
    voiceChunks = [];
    $("voice-orb").classList.remove("listening");
    $("voice-mic-button").innerHTML = MIC_ICON;
    $("voice-stop-button").disabled = true;
    if (!blob.size) {
      $("voice-status-title").textContent = "Запись пустая";
      $("voice-status-text").textContent = "Нажми на микрофон и попробуй ещё раз.";
      return;
    }
    if (blob.size > 3 * 1024 * 1024) {
      $("voice-status-title").textContent = "Запись слишком длинная";
      $("voice-status-text").textContent = "Сократи голосовое сообщение и попробуй ещё раз.";
      return;
    }
    try {
      $("voice-status-title").textContent = "Распознаю речь…";
      $("voice-status-text").textContent = "Отправляю запись помощнику.";
      const audioBase64 = await blobToBase64(blob);
      const data = await api("/api/family/transcribe", {
        method: "POST",
        body: JSON.stringify({ audioBase64, mimeType: blob.type || mimeType || "audio/mp4" })
      });
      const transcript = String(data.transcript || "").trim();
      if (!transcript) throw new Error("Не удалось разобрать речь. Попробуй сказать ещё раз.");
      $("voice-status-text").textContent = transcript;
      await sendChatMessage(transcript);
    } catch (error) {
      $("voice-status-title").textContent = "Не удалось обработать голос";
      $("voice-status-text").textContent = error.message || "Попробуй ещё раз.";
    }
  };
  voiceRecorder.start();
  $("voice-orb").classList.add("listening");
  $("voice-mic-button").innerHTML = MIC_ICON;
  $("voice-stop-button").disabled = false;
  $("voice-status-title").textContent = "Слушаю…";
  $("voice-status-text").textContent = "Удерживай кнопку, пока говоришь. Отпусти — сообщение отправится.";
}

$("text-mode-button").addEventListener("click", () => setConversationMode("text"));
$("voice-mode-button").addEventListener("click", () => setConversationMode("voice"));

const voiceMicButton = $("voice-mic-button");
function releaseVoiceHold() {
  if (!voiceHoldActive) return;
  voiceHoldActive = false;
  voiceMicButton.classList.remove("recording");
  voiceMicButton.setAttribute("aria-pressed", "false");
  voiceMicButton.innerHTML = MIC_ICON;
  voiceMicButton.setAttribute("aria-label", "Удерживай, чтобы говорить");
  if (voiceRecorder?.state === "recording") {
    voiceRecorder.stop();
  } else if (voiceHoldStartPromise) {
    void voiceHoldStartPromise.then(() => {
      if (voiceRecorder?.state === "recording") voiceRecorder.stop();
    }).catch(() => {});
  }
}

voiceMicButton.addEventListener("pointerdown", event => {
  if (state.busy || voiceHoldActive || liveVoice.active) return;
  event.preventDefault();
  voiceHoldActive = true;
  try { voiceMicButton.setPointerCapture(event.pointerId); } catch {}
  voiceMicButton.classList.add("recording");
  voiceMicButton.setAttribute("aria-pressed", "true");
  voiceMicButton.setAttribute("aria-label", "Отпусти, чтобы отправить сообщение");
  voiceMicButton.innerHTML = MIC_ICON;
  prepareSpeechOutput();
  $("voice-status-title").textContent = "Запрашиваю микрофон…";
  $("voice-status-text").textContent = "Разреши доступ к микрофону, если браузер спросит.";
  voiceHoldStartPromise = startRecordedVoice().then(() => {
    if (!voiceHoldActive && voiceRecorder?.state === "recording") voiceRecorder.stop();
  }).catch(error => {
    $("voice-status-title").textContent = "Микрофон недоступен";
    $("voice-status-text").textContent = error?.name === "NotAllowedError"
      ? "Разреши доступ к микрофону для этого сайта в настройках браузера."
      : (error?.message || "Проверь разрешение на микрофон и попробуй ещё раз.");
    if (voiceStream) voiceStream.getTracks().forEach(track => track.stop());
    voiceStream = null;
    voiceRecorder = null;
    voiceChunks = [];
    voiceMicButton.classList.remove("recording");
    voiceMicButton.innerHTML = MIC_ICON;
    voiceMicButton.setAttribute("aria-pressed", "false");
    voiceHoldActive = false;
  }).finally(() => {
    voiceHoldStartPromise = null;
  });
});

voiceMicButton.addEventListener("pointerup", event => {
  event.preventDefault();
  releaseVoiceHold();
});
voiceMicButton.addEventListener("pointercancel", releaseVoiceHold);
voiceMicButton.addEventListener("contextmenu", event => event.preventDefault());

$("chat-input").addEventListener("input", event => {
  event.target.style.height = "auto";
  event.target.style.height = Math.min(event.target.scrollHeight, 160) + "px";
});

document.querySelectorAll("[data-prompt]").forEach(button => {
  button.addEventListener("click", () => {
    $("chat-input").value = button.dataset.prompt || "";
    $("chat-input").focus();
  });
});

$("new-chat").addEventListener("click", newChat);

function showView(view) {
  const isPersonalChat = view === "chat" || view === "work";
  if (!isPersonalChat && state.conversationMode === "voice") {
    if (liveVoice.active) void stopLiveVoice({ persist: true, quiet: true });
    if (voiceRecognition) {
      voiceRecognition.onend = null;
      try { voiceRecognition.stop(); } catch { /* already stopped */ }
      voiceRecognition = null;
    }
    if (voiceRecorder?.state === "recording") stopVoiceRecognition();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  state.currentView = view;
  $("chat-view").classList.toggle("hidden", !isPersonalChat);
  $("group-chat-view").classList.toggle("hidden", view !== "group-chat");
  $("memory-view").classList.toggle("hidden", view !== "memory");
  $("family-view").classList.toggle("hidden", view !== "family");

  const showPersonalChatList = isPersonalChat;
  $("conversation-heading").classList.toggle("hidden", !showPersonalChatList);
  $("conversation-list").classList.toggle("hidden", !showPersonalChatList);
  $("new-chat").classList.toggle("hidden", !showPersonalChatList);

  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
  });

  const labels = {
    chat: ["ЛИЧНОЕ ОБЩЕНИЕ", "Общение"],
    work: ["РАБОТА И УЧЁБА", "Работа / Учёба"],
    "group-chat": ["ОБЩЕЕ ПРОСТРАНСТВО СЕМЬИ", "Семейный чат"],
    memory: ["ВАША ПЕРСОНАЛЬНАЯ ПАМЯТЬ", "Моя память"],
    family: ["ОБЩЕЕ СЕМЕЙНОЕ ПРОСТРАНСТВО", "Семья"]
  };
  $("view-eyebrow").textContent = labels[view][0];
  $("view-title").textContent = labels[view][1];
  const compactGroupHeader = view === "group-chat";
  $("view-eyebrow").classList.toggle("hidden", compactGroupHeader);
  $("privacy-label").classList.toggle("hidden", compactGroupHeader);
  $("privacy-label-text").textContent =
    view === "group-chat" ? "Общая переписка семьи" : "Приватный профиль";
  $("privacy-label").classList.toggle("group-mode", compactGroupHeader);

  if (view === "memory") loadMemories();
  if (view === "family") refreshFamily();
  if (view === "group-chat") {
    updatePushButton();
    loadGroupMessages({ reset: true });
    if (!state.groupChatPollTimer) {
      state.groupChatPollTimer = window.setInterval(() => {
        if (state.currentView === "group-chat") loadGroupMessages({ silent: true });
      }, 5000);
    }
  } else if (state.groupChatPollTimer) {
    window.clearInterval(state.groupChatPollTimer);
    state.groupChatPollTimer = null;
  }
  closeMobileMenu();
}

document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", () => {
    const view = button.dataset.view;
    if (view === "chat") openChatSpace("personal");
    else if (view === "work") openChatSpace("work");
    else showView(view);
  });
});

async function loadMemories() {
  const list = $("memory-list");
  const candidates = $("candidate-list");
  list.replaceChildren();
  candidates.replaceChildren();
  try {
    const data = await api("/api/family/memories");
    if (!data.memories?.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "Пока нет сохранённых воспоминаний. Помощник начнёт выделять важные факты по ходу разговоров.";
      list.append(empty);
    }
    (data.memories || []).forEach(memory => {
      const card = document.createElement("div");
      card.className = "memory-card";
      const main = document.createElement("div");
      main.className = "memory-main";
      const strong = document.createElement("strong");
      strong.textContent = memory.content;
      const meta = document.createElement("div");
      meta.className = "memory-meta";
      meta.textContent = (memory.visibility === "shared" ? "Общая семейная память" : "Личная память") + " · " + (memory.category || "Общее");
      main.append(strong, meta);
      const side = document.createElement("div");
      const tag = document.createElement("span");
      tag.className = "memory-tag";
      tag.textContent = memory.visibility === "shared" ? "Семья" : "Личное";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "delete-memory";
      remove.textContent = "Удалить";
      remove.hidden = memory.visibility === "shared" &&
        state.profile?.membership?.role !== "owner";
      remove.addEventListener("click", () => deleteMemory(memory.id));
      side.append(tag, remove);
      card.append(main, side);
      list.append(card);
    });

    if (data.candidates?.length) {
      const heading = document.createElement("h3");
      heading.textContent = "Предложения для общей памяти";
      heading.className = "candidate-heading";
      candidates.append(heading);
      data.candidates.forEach(candidate => {
        const card = document.createElement("div");
        card.className = "candidate-card";
        const main = document.createElement("div");
        main.className = "memory-main";
        const strong = document.createElement("strong");
        strong.textContent = candidate.content;
        const meta = document.createElement("div");
        meta.className = "memory-meta";
        meta.textContent = "Предложение для общей памяти. До подтверждения оно не используется в беседах других участников.";
        main.append(strong, meta);
        const actions = document.createElement("div");
        actions.className = "candidate-actions";
        const approve = document.createElement("button");
        approve.className = "candidate-action approve";
        approve.type = "button";
        approve.textContent = "Подтвердить";
        approve.disabled = state.profile?.membership?.role !== "owner";
        approve.title = approve.disabled ? "Подтвердить может владелец семьи" : "";
        approve.addEventListener("click", () => reviewCandidate(candidate.id, "approve-shared"));
        const reject = document.createElement("button");
        reject.className = "candidate-action";
        reject.type = "button";
        reject.textContent = "Отклонить";
        reject.addEventListener("click", () => reviewCandidate(candidate.id, "reject-candidate"));
        actions.append(approve, reject);
        card.append(main, actions);
        candidates.append(card);
      });
    }
  } catch (error) {
    const message = document.createElement("p");
    message.className = "muted";
    message.textContent = error.message || "Не удалось загрузить память.";
    list.append(message);
  }
}

async function deleteMemory(id) {
  try {
    await api("/api/family/memories", {
      method: "POST",
      body: JSON.stringify({ action: "delete", id })
    });
    toast("Запись удалена");
    await loadMemories();
  } catch (error) { toast(error.message); }
}

async function reviewCandidate(id, action) {
  try {
    await api("/api/family/memories", {
      method: "POST",
      body: JSON.stringify({ action, id })
    });
    toast(action === "approve-shared" ? "Добавлено в общую память" : "Предложение отклонено");
    await loadMemories();
  } catch (error) { toast(error.message); }
}

async function refreshFamily() {
  try {
    state.profile = await api("/api/family/profile");
    renderProfile();
  } catch (error) { toast(error.message); }
}

$("create-invite").addEventListener("click", async () => {
  const button = $("create-invite");
  button.disabled = true;
  try {
    const data = await api("/api/family/profile", {
      method: "POST",
      body: JSON.stringify({ action: "create-invite" })
    });
    $("invite-result").classList.remove("hidden");
    $("invite-result").replaceChildren();
    const code = document.createElement("strong");
    code.textContent = String(data.code || "");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Скопировать";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        toast("Код скопирован");
      } catch {
        toast("Не удалось скопировать. Выдели код вручную.");
      }
    });
    $("invite-result").append(code, copy);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});

function setMobileMenuOpen(open) {
  const sidebar = $("sidebar");
  const button = $("mobile-menu");
  const isOpen = Boolean(open);
  sidebar.classList.toggle("open", isOpen);
  button.setAttribute("aria-expanded", String(isOpen));
  button.setAttribute("aria-label", isOpen ? "Закрыть меню" : "Открыть меню");
}

function closeMobileMenu() {
  setMobileMenuOpen(false);
}

$("mobile-menu").addEventListener("click", () => {
  setMobileMenuOpen(!$("sidebar").classList.contains("open"));
});
$("sidebar-backdrop").addEventListener("click", closeMobileMenu);
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeMobileMenu();
});

async function signOut() {
  if (liveVoice.active) await stopLiveVoice({ persist: true, quiet: true });
  try {
    if (state.session?.access_token && state.config?.authReady) {
      await fetch(state.config.supabaseUrl + "/auth/v1/logout?scope=local", {
        method: "POST",
        headers: {
          apikey: state.config.supabasePublishableKey,
          Authorization: "Bearer " + state.session.access_token
        }
      });
    }
  } catch { /* Local session is still cleared. */ }
  await saveSession(null);
  state.profile = null;
  state.conversationId = null;
  localStorage.removeItem("familyAssistantConversation");
  localStorage.removeItem("familyAssistantConversation:personal");
  localStorage.removeItem("familyAssistantConversation:work");
  if (state.groupChatPollTimer) {
    window.clearInterval(state.groupChatPollTimer);
    state.groupChatPollTimer = null;
  }
  state.groupMessageIds.clear();
  showAuth();
}

$("signout-button").addEventListener("click", signOut);
$("setup-signout").addEventListener("click", signOut);

async function showBootError(message) {
  $("auth-view").classList.add("hidden");
  $("setup-view").classList.add("hidden");
  $("workspace-view").classList.add("hidden");
  $("boot-view").classList.remove("hidden");
  $("boot-message").textContent = message;
  $("boot-spinner").classList.add("hidden");
  const retryButton = $("boot-retry");
  retryButton.disabled = false;
  retryButton.classList.remove("hidden");
  $("boot-login").classList.remove("hidden");
}

async function start() {
  try {
    // Read the persistent session before network requests so a temporary
    // configuration/API failure never looks like a request to log in again.
    state.session = await readSession();

    try {
      await loadConfig();
    } catch (error) {
      if (state.session) {
        await showBootError("Не удалось подключиться к сервису. Сохранённый вход на месте. Нажми «Повторить подключение».");
      } else {
        showAuth();
        setMessage("auth-message", error.message || "Не удалось запустить приложение.");
      }
      return;
    }

    if (!state.session) {
      showAuth();
      return;
    }

    let profile;
    try {
      profile = await api("/api/family/profile");
    } catch (firstError) {
      if (!state.session) {
        showAuth();
        return;
      }
      // A cold start or brief network interruption should recover silently.
      await new Promise(resolve => window.setTimeout(resolve, 700));
      try {
        profile = await api("/api/family/profile");
      } catch (secondError) {
        if (!state.session) {
          showAuth();
          return;
        }
        console.warn("Saved session is intact; startup API is temporarily unavailable.", secondError);
        await showBootError("Не удалось подключиться. Сохранённый вход не удалён. Нажми «Повторить подключение».");
        return;
      }
    }

    await enterWithProfile(profile);
  } catch (error) {
    if (state.session) {
      console.warn("Family app startup failed while the saved session is intact.", error);
      await showBootError("Сохранённый вход на месте. Не удалось завершить запуск. Нажми «Повторить подключение».");
    } else {
      showAuth();
      setMessage("auth-message", error.message || "Не удалось запустить приложение.");
    }
  }
}

$("boot-retry").addEventListener("click", async () => {
  const button = $("boot-retry");
  button.disabled = true;
  button.classList.add("hidden");
  $("boot-message").textContent = "Повторно подключаемся к семейному пространству";
  $("boot-spinner").classList.remove("hidden");
  await start();
  button.disabled = false;
});

$("boot-login").addEventListener("click", () => {
  // Keep the stored session untouched. A successful new login will replace it.
  state.session = null;
  showAuth();
  setMessage("auth-message", "Сохранённый вход пока не удалён. Введи номер и пароль, чтобы восстановить доступ.", "info");
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/family/sw.js").catch(() => {});
  });
}

start();
