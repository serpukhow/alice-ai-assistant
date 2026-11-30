const state = {
  config: null,
  session: null,
  pendingPhone: "",
  profile: null,
  currentView: "chat",
  conversationId: null,
  busy: false
};

const $ = id => document.getElementById(id);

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

function saveSession(value) {
  state.session = value;
  if (value) sessionStorage.setItem("familyAssistantSession", JSON.stringify(value));
  else sessionStorage.removeItem("familyAssistantSession");
}

function readSession() {
  try {
    const value = JSON.parse(sessionStorage.getItem("familyAssistantSession") || "null");
    return value?.access_token ? value : null;
  } catch {
    return null;
  }
}

async function loadConfig() {
  const response = await fetch("/api/family/config", { cache: "no-store" });
  if (!response.ok) throw new Error("Не удалось загрузить конфигурацию приложения.");
  state.config = await response.json();

  if (!state.config.authReady) {
    setMessage(
      "auth-message",
      "В тестовом окружении ещё не задан публичный ключ Supabase. Добавь SUPABASE_PUBLISHABLE_KEY в Vercel Preview."
    );
    $("auth-submit").disabled = true;
  } else if (!state.config.phoneLoginReady) {
    setMessage(
      "auth-message",
      "На сервере не настроен ключ для проверки закрытого списка телефонов. Проверь SUPABASE_SECRET_KEY в Vercel Preview."
    );
    $("auth-submit").disabled = true;
  } else {
    $("auth-submit").disabled = false;
  }
  $("provider-label").textContent = "Gemini + Cloudflare";
}

async function supabaseAuth(path, payload) {
  if (!state.config?.authReady) {
    throw new Error("Не настроен SUPABASE_PUBLISHABLE_KEY в Vercel Preview.");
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
    throw new Error(data.msg || data.message || data.error_description || "Ошибка авторизации.");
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

async function refreshSession() {
  if (!state.session?.refresh_token) throw new Error("Сессия истекла. Войди снова.");
  const data = await supabaseAuth("token?grant_type=refresh_token", {
    refresh_token: state.session.refresh_token
  });
  const next = sessionFromAuth(data);
  if (!next) throw new Error("Не удалось обновить сессию.");
  saveSession(next);
  return next;
}

async function getValidSession() {
  if (!state.session) throw new Error("Сначала войди в аккаунт.");
  if (Number(state.session.expires_at || 0) <= Math.floor(Date.now() / 1000) + 60) {
    await refreshSession();
  }
  return state.session;
}

async function api(path, options = {}) {
  const session = await getValidSession();
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + session.access_token,
      ...(options.headers || {})
    },
    cache: "no-store"
  });
  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    try { await refreshSession(); } catch {
      saveSession(null);
      showAuth();
      throw new Error("Сессия истекла. Войди снова.");
    }
  }
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос.");
  return data;
}

function showAuth() {
  $("auth-view").classList.remove("hidden");
  $("setup-view").classList.add("hidden");
  $("workspace-view").classList.add("hidden");
}

function showSetup() {
  $("auth-view").classList.add("hidden");
  $("setup-view").classList.remove("hidden");
  $("workspace-view").classList.add("hidden");
}

function showWorkspace() {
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

async function afterLogin() {
  const profile = await api("/api/family/profile");
  state.profile = profile;
  if (!profile.family) {
    showSetup();
    return;
  }
  showWorkspace();
  await loadConversationList();
  const savedId = sessionStorage.getItem("familyAssistantConversation");
  if (savedId) {
    try { await openConversation(savedId); }
    catch { newChat(); }
  } else {
    newChat();
  }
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

async function requestPhoneCode(phone) {
  const response = await fetch("/api/family/auth/request-otp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone }),
    cache: "no-store"
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Не удалось запросить код подтверждения.");
  }
  return data;
}

$("auth-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("auth-submit");
  button.disabled = true;

  try {
    if (!state.pendingPhone) {
      const phone = normalizePhone($("auth-phone").value);
      setMessage("auth-message", "Проверяем номер и отправляем код...", "info");
      const data = await requestPhoneCode(phone);
      state.pendingPhone = data.phone || phone;
      $("auth-phone").readOnly = true;
      $("otp-step").classList.remove("hidden");
      $("change-phone").classList.remove("hidden");
      $("auth-submit").textContent = "Подтвердить код";
      $("auth-otp").focus();
      setMessage(
        "auth-message",
        "Код запрошен. Введи одноразовый код подтверждения для этого номера.",
        "success"
      );
      return;
    }

    const token = $("auth-otp").value.trim();
    if (token.length !== 6 || !isDigits(token)) {
      throw new Error("Введи шестизначный код подтверждения.");
    }

    setMessage("auth-message", "Проверяем код...", "info");
    const data = await supabaseAuth("verify", {
      phone: state.pendingPhone,
      token,
      type: "sms"
    });
    const session = sessionFromAuth(data);
    if (!session) {
      throw new Error("Код принят, но Supabase не вернул сессию. Проверь настройки Phone Auth.");
    }

    saveSession(session);
    state.pendingPhone = "";
    await afterLogin();
  } catch (error) {
    setMessage("auth-message", error.message || "Не удалось подтвердить номер.", "error");
  } finally {
    button.disabled = false;
  }
});

$("change-phone").addEventListener("click", () => {
  state.pendingPhone = "";
  $("auth-phone").readOnly = false;
  $("auth-otp").value = "";
  $("otp-step").classList.add("hidden");
  $("change-phone").classList.add("hidden");
  $("auth-submit").textContent = "Получить код";
  setMessage("auth-message", "");
  $("auth-phone").focus();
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

function newChat() {
  state.conversationId = null;
  sessionStorage.removeItem("familyAssistantConversation");
  $("chat-messages").replaceChildren();
  renderWelcome();
  $("chat-agent-label").textContent = "Семейный помощник";
  document.querySelectorAll(".conversation-item").forEach(item => item.classList.remove("active"));
  showView("chat");
  $("chat-input").focus();
}

async function loadConversationList() {
  const data = await api("/api/family/chat");
  const list = $("conversation-list");
  list.replaceChildren();
  (data.conversations || []).forEach(conversation => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "conversation-item";
    button.textContent = conversation.title || "Новый разговор";
    button.dataset.id = conversation.id;
    if (conversation.id === state.conversationId) button.classList.add("active");
    button.addEventListener("click", () => openConversation(conversation.id));
    list.append(button);
  });
}

async function openConversation(id) {
  const data = await api("/api/family/chat?conversationId=" + encodeURIComponent(id));
  state.conversationId = data.conversation.id;
  sessionStorage.setItem("familyAssistantConversation", state.conversationId);
  $("chat-messages").replaceChildren();
  if (!data.messages?.length) renderWelcome();
  (data.messages || []).forEach(item => {
    addMessage(item.role === "user" ? "user" : "assistant", item.content);
  });
  $("chat-agent-label").textContent = labelForAgent(data.conversation.mode);
  await loadConversationList();
  showView("chat");
}

function labelForAgent(mode) {
  return ({
    auto: "Автоматический выбор помощника",
    general: "Семейный помощник",
    tutor: "Помощник по учёбе",
    planner: "Планировщик"
  })[mode] || "Семейный помощник";
}

$("chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (state.busy) return;
  const input = $("chat-input");
  const message = input.value.trim();
  if (!message) return;

  state.busy = true;
  $("send-button").disabled = true;
  input.value = "";
  addMessage("user", message);
  const typing = addMessage("assistant", "Думаю…", "Помощник");
  typing.classList.add("typing");

  try {
    const data = await api("/api/family/chat", {
      method: "POST",
      body: JSON.stringify({
        message,
        conversationId: state.conversationId,
        mode: $("agent-mode").value
      })
    });
    typing.remove();
    state.conversationId = data.conversationId;
    sessionStorage.setItem("familyAssistantConversation", state.conversationId);
    addMessage("assistant", data.answer, data.agent?.label || "Помощник");
    $("chat-agent-label").textContent = data.agent?.label || "Семейный помощник";
    $("last-provider").textContent = "Ответ: " + data.provider;
    await loadConversationList();
    if (data.memoryExtractionScheduled) {
      // Extraction runs in the background. The Memory tab will show new records after reload.
      console.info("Automatic memory review scheduled.");
    }
  } catch (error) {
    typing.remove();
    addMessage("assistant", error.message || "Не удалось получить ответ.", "Система");
  } finally {
    state.busy = false;
    $("send-button").disabled = false;
    input.focus();
  }
});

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
  state.currentView = view;
  $("chat-view").classList.toggle("hidden", view !== "chat");
  $("memory-view").classList.toggle("hidden", view !== "memory");
  $("family-view").classList.toggle("hidden", view !== "family");

  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
  });

  const labels = {
    chat: ["ВАШ ЛИЧНЫЙ ПОМОЩНИК", "Общение"],
    memory: ["ВАША ПЕРСОНАЛЬНАЯ ПАМЯТЬ", "Моя память"],
    family: ["ОБЩЕЕ СЕМЕЙНОЕ ПРОСТРАНСТВО", "Семья"]
  };
  $("view-eyebrow").textContent = labels[view][0];
  $("view-title").textContent = labels[view][1];

  if (view === "memory") loadMemories();
  if (view === "family") refreshFamily();
  $("sidebar").classList?.remove("open");
}

document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", () => showView(button.dataset.view));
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

$("mobile-menu").addEventListener("click", () => {
  $("sidebar").classList.toggle("open");
});

async function signOut() {
  try {
    if (state.session?.access_token && state.config?.authReady) {
      await fetch(state.config.supabaseUrl + "/auth/v1/logout", {
        method: "POST",
        headers: {
          apikey: state.config.supabasePublishableKey,
          Authorization: "Bearer " + state.session.access_token
        }
      });
    }
  } catch { /* Local session is still cleared. */ }
  saveSession(null);
  state.profile = null;
  state.conversationId = null;
  sessionStorage.removeItem("familyAssistantConversation");
  showAuth();
}

$("signout-button").addEventListener("click", signOut);
$("setup-signout").addEventListener("click", signOut);

async function start() {
  try {
    await loadConfig();
    state.session = readSession();

    if (state.session) {
      try {
        await afterLogin();
        return;
      } catch (error) {
        if (error.message?.includes("Supabase public key")) {
          setMessage("auth-message", error.message);
        } else {
          saveSession(null);
        }
      }
    }
    showAuth();
  } catch (error) {
    showAuth();
    setMessage("auth-message", error.message || "Не удалось запустить приложение.");
  }
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/family/sw.js").catch(() => {});
  });
}

start();
