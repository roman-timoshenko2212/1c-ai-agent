const $ = (id) => document.getElementById(id);
let session,
  activeId,
  widget,
  generation = 0,
  retryRequest;
let chats = [];
let poll;
const channel = new BroadcastChannel("onec-session");
const friendly = {
  invalid_message: "Проверьте текст сообщения.",
  chat_not_found: "Диалог не найден.",
  unauthenticated: "Войдите в свою учётную запись 1С.",
};
async function api(url, method = "GET", body) {
  let response;
  try {
    response = await fetch(new URL("." + url, document.baseURI), {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Сервер чата недоступен. Проверьте соединение и повторите.");
  }
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    const error = new Error(
      result.message || friendly[result.error] || "Запрос не выполнен. Попробуйте ещё раз.",
    );
    error.code = result.error;
    error.status = response.status;
    throw error;
  }
  return result;
}
function showNavigation(show) {
  $("workspace").classList.toggle("nav-open", show);
  $("shade").hidden = !show;
}
function showLogin(message = "") {
  generation++;
  clearTimeout(poll);
  activeId = null;
  session = null;
  widget = null;
  chats = [];
  retryRequest = null;
  $("chat-mount").replaceChildren();
  $("history").replaceChildren();
  $("workspace").hidden = true;
  $("login").hidden = false;
  $("boot").hidden = true;
  $("password").value = "";
  $("login-status").textContent = message;
  $("retry-row").hidden = true;
  $("reply-status").textContent = "";
  window.history.replaceState(null, "", location.pathname + location.search);
}
function showFailure(error) {
  if (error.status === 401) showLogin(error.message);
  else $("reply-status").textContent = error.message;
}
function paintHistory() {
  const nodes = chats.map((chat) => {
    const button = document.createElement("button");
    button.textContent = chat.title;
    button.title = chat.title;
    button.setAttribute("aria-current", String(chat.chatId === activeId));
    button.onclick = () => openChat(chat.chatId).catch(showFailure);
    return button;
  });
  if (!nodes.length) {
    const hint = document.createElement("div");
    hint.className = "history-empty";
    hint.textContent = "Здесь появятся ваши диалоги";
    nodes.push(hint);
  }
  $("history").replaceChildren(...nodes);
  $("chat-title").textContent = chats.find((c) => c.chatId === activeId)?.title || "Новый диалог";
}
async function refreshChats() {
  const current = session;
  const result = await api("/v1/chats");
  if (session !== current) return;
  chats = result.chats;
  paintHistory();
}
function safeText(value) {
  // Deep Chat receives text messages only. Neutralize inline HTML and remote media in Markdown.
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/!\[/g, "\\![");
}
async function openChat(id) {
  const ticket = ++generation;
  clearTimeout(poll);
  activeId = id;
  retryRequest = null;
  showNavigation(false);
  paintHistory();
  window.history.replaceState(
    null,
    "",
    location.pathname + location.search + (id ? "#chat=" + encodeURIComponent(id) : ""),
  );
  $("retry-row").hidden = true;
  $("reply-status").textContent = "";
  $("chat-mount").replaceChildren();
  $("empty").hidden = true;
  const history = id ? (await api("/v1/chats/" + encodeURIComponent(id) + "/messages")).messages : [];
  if (ticket !== generation) return;
  await customElements.whenDefined("deep-chat");
  if (ticket !== generation) return;
  const chat = document.createElement("deep-chat");
  widget = chat;
  chat.chatStyle = {
    height: "100%",
    width: "100%",
    border: "none",
    background: "transparent",
    fontFamily: "Inter, Arial, sans-serif",
  };
  chat.history = history.map((m) => ({ role: m.role === "user" ? "user" : "ai", text: safeText(m.text) }));
  chat.requestBodyLimits = { maxMessages: 1 };
  chat.errorMessages = { displayServiceErrorMessages: true };
  chat.inputAreaStyle = { background: "transparent", padding: "12px 0 2px" };
  chat.textInput = {
    placeholder: { text: "Ваш вопрос по данным 1С…", style: { color: "#78827a" } },
    styles: {
      container: {
        border: "1px solid #cbd4c8",
        borderRadius: "16px",
        backgroundColor: "#fff",
        boxShadow: "0 3px 14px #253c2608",
        minHeight: "55px",
        width: "96%",
        padding: "5px",
      },
      text: { padding: "11px 6px", fontSize: "15px", lineHeight: "1.5" },
      focus: { borderColor: "#788e7c", boxShadow: "0 0 0 2px #e3ebe1" },
    },
  };
  chat.submitButtonStyles = {
    position: "inside-end",
    tooltip: { text: "Отправить" },
    submit: {
      container: {
        default: {
          backgroundColor: "#244438",
          borderRadius: "11px",
          width: "35px",
          height: "35px",
          marginRight: "8px",
        },
      },
      svg: { styles: { default: { color: "#fff", width: "17px", height: "17px" } } },
    },
  };
  chat.messageStyles = {
    default: {
      shared: {
        bubble: {
          fontSize: "15px",
          lineHeight: "1.65",
          color: "#24332a",
          maxWidth: "88%",
          overflowWrap: "anywhere",
        },
      },
      user: {
        bubble: { backgroundColor: "#eaf0e6", borderRadius: "15px 15px 4px 15px", padding: "12px 17px" },
      },
      ai: { bubble: { backgroundColor: "transparent", padding: "10px 12px" } },
    },
    error: { bubble: { backgroundColor: "#fcf1e4", color: "#7e4219" } },
  };
  chat.auxiliaryStyle =
    "table{border-collapse:collapse;display:block;max-width:100%;overflow-x:auto;font-size:13px}th,td{border:1px solid #d6ddd4;padding:6px 9px;text-align:left}th{background:#edf1e9}p{margin:.45em 0}#text-input{font-family:inherit}";
  let chatId = id;
  chat.connect = {
    handler: async (body, signals) => {
      const text = body.messages?.at(-1)?.text?.trim();
      if (!text) {
        await signals.onResponse({ error: "Введите вопрос." });
        return;
      }
      $("empty").hidden = true;
      $("retry-row").hidden = true;
      $("reply-status").textContent = "Готовлю ответ…";
      const requestId = crypto.randomUUID();
      try {
        if (!chatId) {
          chatId = (await api("/v1/chats", "POST", {})).chatId;
          if (ticket === generation) {
            activeId = chatId;
            window.history.replaceState(
              null,
              "",
              location.pathname + location.search + "#chat=" + encodeURIComponent(chatId),
            );
          }
        }
        const result = await api("/v1/chats/" + chatId + "/messages", "POST", { text, requestId });
        if (ticket !== generation) return;
        await signals.onResponse({ text: safeText(result.text) });
        $("reply-status").textContent = "";
      } catch (error) {
        if (ticket !== generation) return;
        if (error.status === 401) {
          showLogin(error.message);
          return;
        }
        await signals.onResponse({ error: error.message });
        $("reply-status").textContent = "";
        if (chatId) {
          retryRequest = { chatId, text, requestId };
          $("retry-row").hidden = false;
        }
      } finally {
        if (session && ticket === generation) await refreshChats().catch(showFailure);
      }
    },
  };
  $("chat-mount").replaceChildren(chat);
  $("empty").hidden = history.length > 0;
  const last = history.at(-1);
  if (last?.state === "running") {
    $("reply-status").textContent = "Ответ готовится…";
    poll = setTimeout(() => {
      if (ticket === generation) openChat(id).catch(showFailure);
    }, 2500);
  } else if (last?.state === "interrupted") {
    retryRequest = { chatId: id, text: last.text, requestId: last.requestId };
    $("retry-row").hidden = false;
    $("reply-status").textContent = "Предыдущий запрос был прерван.";
  }
}
async function enter(info) {
  if (!info.connected) {
    showLogin("Подтвердите личную учётную запись 1С для чтения данных.");
    $("username").value = info.user.name;
    return;
  }
  session = info;
  clearTimeout(poll);
  $("who").textContent = info.user.name;
  $("initial").textContent = Array.from(info.user.name)[0]?.toLocaleUpperCase() || "•";
  $("boot").hidden = true;
  $("login").hidden = true;
  $("workspace").hidden = false;
  await refreshChats();
  const selected = new URLSearchParams(location.hash.slice(1)).get("chat");
  await openChat(chats.some((c) => c.chatId === selected) ? selected : null);
}
$("login-form").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector(".primary");
  button.disabled = true;
  $("login-status").textContent = "Проверяем доступ к публикации 1С…";
  try {
    const info = await api("/v1/session", "POST", {
      username: $("username").value.trim(),
      password: $("password").value,
    });
    $("password").value = "";
    channel.postMessage("changed");
    await enter(info);
  } catch (error) {
    $("login-status").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
document.querySelector(".eye").onclick = (event) => {
  const shown = $("password").type === "password";
  $("password").type = shown ? "text" : "password";
  event.currentTarget.setAttribute("aria-label", shown ? "Скрыть пароль" : "Показать пароль");
  event.currentTarget.setAttribute("aria-pressed", String(shown));
};
$("logout").onclick = async () => {
  try {
    await api("/v1/session", "DELETE");
    channel.postMessage("changed");
    showLogin();
  } catch (e) {
    showFailure(e);
  }
};
$("new").onclick = () => openChat(null).catch(showFailure);
$("menu").onclick = () => showNavigation(true);
$("shade").onclick = () => showNavigation(false);
document.querySelectorAll("[data-question]").forEach(
  (b) =>
    (b.onclick = () => {
      if (widget) widget.submitUserMessage({ text: b.dataset.question });
    }),
);
$("retry").onclick = async () => {
  if (!retryRequest) return;
  const ticket = generation;
  const { chatId, text, requestId } = retryRequest;
  $("retry").disabled = true;
  $("reply-status").textContent = "Повторяем запрос…";
  try {
    await api("/v1/chats/" + chatId + "/messages", "POST", { text, requestId });
    if (ticket === generation) await openChat(chatId);
  } catch (e) {
    if (ticket === generation) showFailure(e);
  } finally {
    $("retry").disabled = false;
  }
};
async function restore() {
  try {
    await enter(await api("/v1/session"));
  } catch (e) {
    showLogin(e.status === 401 ? "" : e.message);
  }
}
channel.onmessage = () => restore();
document.addEventListener("visibilitychange", async () => {
  if (!document.hidden && session) {
    try {
      const info = await api("/v1/session");
      if (info.user.name !== session.user.name) await enter(info);
    } catch (e) {
      showFailure(e);
    }
  }
});
window.addEventListener("message", async (event) => {
  if (
    event.origin !== location.origin ||
    event.source !== window.parent ||
    event.data?.type !== "onec:login" ||
    typeof event.data.assertion !== "string"
  )
    return;
  try {
    await enter(await api("/v1/session/exchange", "POST", { assertion: event.data.assertion }));
  } catch (e) {
    showLogin(e.message);
  }
});
restore();
