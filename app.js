(function () {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = (cfg.RELAY_URL || "").replace(/\/$/, "");
  const GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  const TOKEN_KEY = "ai_office_token";
  const EMAIL_KEY = "ai_office_email";
  const MODE_KEY = "ai_office_room_mode";
  const TURNS_KEY = "ai_office_meeting_turns";
  const HIDDEN_KEY = "ai_office_hidden_ids";

  let directTimer = null;
  let roomTimer = null;
  let directTarget = "web"; // "web" (muse) or "pickle"
  let roomMode = sessionStorage.getItem(MODE_KEY) || "single"; // "single" or "meeting"
  let meetingTurns = parseInt(sessionStorage.getItem(TURNS_KEY) || "4", 10);
  if (![4, 8, 16].includes(meetingTurns)) meetingTurns = 4;

  // DOM Elements
  const loginScreen = document.getElementById("login-screen");
  const appScreen = document.getElementById("app-screen");
  const loginError = document.getElementById("login-error");
  const userEmailEl = document.getElementById("user-email");
  const logoutBtn = document.getElementById("logout-btn");

  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabDirect = document.getElementById("tab-direct");
  const tabRoom = document.getElementById("tab-room");

  // Direct tab elements
  const directTargetBtns = document.querySelectorAll("#direct-target-group .pill");
  const directInput = document.getElementById("direct-input");
  const directSendBtn = document.getElementById("direct-send-btn");
  const directList = document.getElementById("direct-list");
  const directStatus = document.getElementById("direct-status");

  // Room tab elements
  const roomStatusLine = document.getElementById("room-status-line");
  const roomClearBtn = document.getElementById("room-clear-btn");
  const roomRestoreBtn = document.getElementById("room-restore-btn");
  const roomFeed = document.getElementById("room-feed");
  const modeSingleBtn = document.getElementById("mode-single-btn");
  const modeMeetingBtn = document.getElementById("mode-meeting-btn");
  const turnsPillGroup = document.getElementById("turns-pill-group");
  const turnsPills = document.querySelectorAll("#turns-pill-group .pill");
  const roomGuideText = document.getElementById("room-guide-text");
  const roomInput = document.getElementById("room-input");
  const roomSendBtn = document.getElementById("room-send-btn");

  // Auth helpers
  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY);
  }

  function logout(msg) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
    stopPolling();
    appScreen.classList.add("hidden");
    loginScreen.classList.remove("hidden");
    if (msg) {
      loginError.textContent = msg;
      loginError.classList.remove("hidden");
    } else {
      loginError.classList.add("hidden");
    }
  }

  async function apiFetch(path, options = {}) {
    const token = getToken();
    const headers = Object.assign({}, options.headers || {});
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    if (options.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }

    const res = await fetch(`${RELAY_URL}${path}`, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      logout("세션이 만료되었습니다. 다시 로그인해 주세요.");
      throw new Error("Unauthorized");
    }
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`HTTP ${res.status}: ${txt}`);
    }
    return res.json();
  }

  // Google Sign-In callback
  window.handleCredentialResponse = async function (response) {
    try {
      loginError.classList.add("hidden");
      const res = await fetch(`${RELAY_URL}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "로그인 권한이 없습니다.");
      }
      const data = await res.json();
      sessionStorage.setItem(TOKEN_KEY, data.token);
      sessionStorage.setItem(EMAIL_KEY, data.email || "");
      showApp();
    } catch (e) {
      loginError.textContent = e.message;
      loginError.classList.remove("hidden");
    }
  };

  function initGoogleButton() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: window.handleCredentialResponse
      });
      window.google.accounts.id.renderButton(
        document.getElementById("google-btn-container"),
        { theme: "outline", size: "large", width: 260 }
      );
    } else {
      setTimeout(initGoogleButton, 300);
    }
  }

  function showApp() {
    loginScreen.classList.add("hidden");
    appScreen.classList.remove("hidden");
    userEmailEl.textContent = sessionStorage.getItem(EMAIL_KEY) || "";
    updateRoomModeUI();
    startPolling();
  }

  // Tabs
  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.tab;
      if (target === "direct") {
        tabDirect.classList.remove("hidden");
        tabRoom.classList.add("hidden");
        pollDirectReplies();
      } else {
        tabDirect.classList.add("hidden");
        tabRoom.classList.remove("hidden");
        syncRoomFeed();
      }
    });
  });

  logoutBtn.addEventListener("click", () => logout());

  // Tab 1: Direct Instructions (25s polling + immediate ack)
  directTargetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      directTargetBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      directTarget = btn.dataset.target;
    });
  });

  directSendBtn.addEventListener("click", async () => {
    const msg = directInput.value.trim();
    if (!msg) return;
    directSendBtn.disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: directTarget,
          target: directTarget === "pickle" ? "pickle" : "muse",
          meeting_turns: 1
        })
      });
      directInput.value = "";
      directStatus.textContent = "전송 완료! 답변 대기 중...";
      pollDirectReplies();
    } catch (e) {
      alert("전송 실패: " + e.message);
    } finally {
      directSendBtn.disabled = false;
    }
  });

  async function pollDirectReplies() {
    if (!getToken()) return;
    try {
      const items = await apiFetch("/api/muse-chat/replies");
      const singleItems = items.filter((it) => (it.max_turns || 1) === 1).reverse();
      renderDirectList(singleItems);

      // Immediately ack un-acked items displayed on screen
      const unackedIds = singleItems.filter((it) => !it.acked).map((it) => it.id);
      if (unackedIds.length > 0) {
        await apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ ids: unackedIds })
        });
      }
      directStatus.textContent = `동기화 완료 (${new Date().toLocaleTimeString()})`;
    } catch (e) {
      // handled
    }
  }

  function renderDirectList(items) {
    directList.innerHTML = "";
    if (items.length === 0) {
      directList.innerHTML = '<p class="status-hint" style="text-align:center;margin-top:20px;">아직 완료된 1회 질문이 없어요.</p>';
      return;
    }
    items.forEach((it) => {
      const el = document.createElement("div");
      el.className = "direct-item";
      const targetName = it.source === "pickle" ? "🥒 피클 AI" : "🎧 메타 뮤즈";
      el.innerHTML = `
        <div class="direct-item-meta">
          <span>${targetName}</span>
          <span>${it.acked ? "확인됨" : "새 답변"}</span>
        </div>
        <div class="direct-q"></div>
        <div class="direct-a"></div>
      `;
      el.querySelector(".direct-q").textContent = it.message;
      el.querySelector(".direct-a").textContent = it.reply || "";
      directList.appendChild(el);
    });
  }

  // Tab 2: Agent Chat Room (28s sync)
  function getHiddenIds() {
    try {
      return JSON.parse(sessionStorage.getItem(HIDDEN_KEY) || "[]");
    } catch {
      return [];
    }
  }

  function setHiddenIds(ids) {
    sessionStorage.setItem(HIDDEN_KEY, JSON.stringify(ids));
    roomRestoreBtn.classList.toggle("hidden", ids.length === 0);
  }

  roomClearBtn.addEventListener("click", async () => {
    try {
      const feed = await apiFetch("/api/agent-chat/feed");
      const allIds = feed.map((it) => it.id);
      setHiddenIds(allIds);
      renderRoomFeed(feed);
    } catch {}
  });

  roomRestoreBtn.addEventListener("click", async () => {
    setHiddenIds([]);
    syncRoomFeed();
  });

  function updateRoomModeUI() {
    sessionStorage.setItem(MODE_KEY, roomMode);
    sessionStorage.setItem(TURNS_KEY, String(meetingTurns));

    if (roomMode === "meeting") {
      modeSingleBtn.classList.remove("active");
      modeMeetingBtn.classList.add("active");
      turnsPillGroup.classList.remove("hidden");
      roomGuideText.textContent = `뮤즈↔피클이 ${meetingTurns}턴 동안 자동 회의합니다.`;
      roomInput.placeholder = `${meetingTurns}턴 자동 회의 주제를 입력하세요...`;
    } else {
      modeSingleBtn.classList.add("active");
      modeMeetingBtn.classList.remove("active");
      turnsPillGroup.classList.add("hidden");
      roomGuideText.textContent = "채팅방에 1회 질문을 보냅니다.";
      roomInput.placeholder = "메시지를 입력하세요...";
    }

    turnsPills.forEach((p) => {
      p.classList.toggle("active", parseInt(p.dataset.turns, 10) === meetingTurns);
    });
  }

  modeSingleBtn.addEventListener("click", () => {
    roomMode = "single";
    updateRoomModeUI();
  });

  modeMeetingBtn.addEventListener("click", () => {
    roomMode = "meeting";
    updateRoomModeUI();
  });

  turnsPills.forEach((p) => {
    p.addEventListener("click", () => {
      meetingTurns = parseInt(p.dataset.turns, 10);
      updateRoomModeUI();
    });
  });

  roomSendBtn.addEventListener("click", async () => {
    const msg = roomInput.value.trim();
    if (!msg) return;
    roomSendBtn.disabled = true;
    try {
      const turns = roomMode === "meeting" ? meetingTurns : 1;
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: turns > 1 ? "agent-room" : "web",
          meeting_turns: turns
        })
      });
      roomInput.value = "";
      syncRoomFeed();
    } catch (e) {
      alert("전송 실패: " + e.message);
    } finally {
      roomSendBtn.disabled = false;
    }
  });

  async function syncRoomFeed() {
    if (!getToken()) return;
    try {
      const feed = await apiFetch("/api/agent-chat/feed");
      renderRoomFeed(feed);
      const hasPending = feed.some((it) => it.status === "pending");
      roomStatusLine.textContent = hasPending
        ? "다음 답변을 기다려요..."
        : `최신 동기화 (${new Date().toLocaleTimeString()})`;
    } catch (e) {
      // handled
    }
  }

  function stripTurn1Prefix(msg) {
    // Strip "[자동 회의 1/N] 주제\n\n안건:\n" to show clean user text
    return msg.replace(/^\[자동 회의 \d+\/\d+\][^\n]*\n+(?:안건:\n)?/, "");
  }

  function renderRoomFeed(feed) {
    const hiddenIds = getHiddenIds();
    roomRestoreBtn.classList.toggle("hidden", hiddenIds.length === 0);
    const visibleFeed = feed.filter((it) => !hiddenIds.includes(it.id));

    roomFeed.innerHTML = "";
    if (visibleFeed.length === 0) {
      roomFeed.innerHTML = '<p class="status-hint" style="text-align:center;margin-top:20px;">대화 내역이 없습니다.</p>';
      return;
    }

    visibleFeed.forEach((it) => {
      const isMeeting = (it.max_turns || 1) > 1;
      const turnIndex = it.turn_index || 1;
      const maxTurns = it.max_turns || 1;
      const turnBadgeHtml = isMeeting ? `<span class="turn-badge">회의 ${turnIndex}/${maxTurns}</span>` : "";

      // 1. Prompt / Relay message
      if (isMeeting && turnIndex >= 2) {
        // Turn 2+ relay: centered 1-line badge
        const targetLabel = it.source === "pickle" ? "피클 AI에게 전달 중" : "메타 뮤즈에게 전달 중";
        const badge = document.createElement("div");
        badge.className = "relay-badge";
        badge.textContent = `🤝 회의 ${turnIndex}/${maxTurns} · ${targetLabel}`;
        roomFeed.appendChild(badge);
      } else {
        // User's original message (Right yellow)
        const userRow = document.createElement("div");
        userRow.className = "msg-row user";
        const cleanText = isMeeting ? stripTurn1Prefix(it.message) : it.message;
        userRow.innerHTML = `
          ${turnBadgeHtml ? `<div style="margin-bottom:4px;">${turnBadgeHtml}</div>` : ""}
          <div class="bubble user"></div>
        `;
        userRow.querySelector(".bubble").textContent = cleanText;
        roomFeed.appendChild(userRow);
      }

      // 2. Agent Reply (if done)
      if (it.status === "done" && it.reply) {
        const isPickle = it.source === "pickle";
        const agentClass = isPickle ? "pickle" : "muse";
        const agentAvatar = isPickle ? "🥒" : "🎧";
        const agentName = isPickle ? "피클 AI" : "메타 뮤즈";

        const agentRow = document.createElement("div");
        agentRow.className = "msg-row agent";
        agentRow.innerHTML = `
          <div class="agent-header">
            <span class="avatar ${agentClass}">${agentAvatar}</span>
            <span class="agent-name">${agentName}</span>
            ${turnBadgeHtml}
          </div>
          <div class="bubble ${agentClass}"></div>
        `;
        agentRow.querySelector(".bubble").textContent = it.reply;
        roomFeed.appendChild(agentRow);
      }
    });

    roomFeed.scrollTop = roomFeed.scrollHeight;
  }

  function startPolling() {
    stopPolling();
    pollDirectReplies();
    syncRoomFeed();
    directTimer = setInterval(pollDirectReplies, 25000); // 25s
    roomTimer = setInterval(syncRoomFeed, 28000); // 28s
  }

  function stopPolling() {
    if (directTimer) clearInterval(directTimer);
    if (roomTimer) clearInterval(roomTimer);
    directTimer = null;
    roomTimer = null;
  }

  // Init
  if (getToken()) {
    showApp();
  } else {
    initGoogleButton();
  }
})();
