import React, { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import "./style.css";

const API = "https://astera-server-65k9.onrender.com";
const CHANNELS = ["general", "technology", "gaming", "music"];
const ICE_SERVERS = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

const ROLE_NAMES = {
  OWNER: "👑 OWNER",
  MODERATOR: "🛡 MODERATOR",
  BETA_TESTER: "🧪 BETA TESTER",
  VERIFIED: "✓ VERIFIED",
  USER: ""
};

function avatarUrl(value) {
  if (!value) return "";
  return value.startsWith("http") ? value : `${API}${value}`;
}

function Avatar({ user, size = 42, onClick }) {
  const [failed, setFailed] = useState(false);
  const name = user?.username || "?";

  return (
    <button
      className="avatar"
      style={{ width: size, height: size, minWidth: size }}
      onClick={onClick}
      title={`Профиль ${name}`}
      type="button"
    >
      {user?.avatar && !failed ? (
        <img
          src={avatarUrl(user.avatar)}
          alt={name}
          onError={() => setFailed(true)}
        />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </button>
  );
}

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem("astera_token") || "");
  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("astera_user") || "null");
    } catch {
      return null;
    }
  });

  const [authMode, setAuthMode] = useState("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [channel, setChannel] = useState("general");
  const [messages, setMessages] = useState([]);
  const [messageText, setMessageText] = useState("");
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [profile, setProfile] = useState(null);
  const [profileAbout, setProfileAbout] = useState("");
  const [profileStatus, setProfileStatus] = useState("");
  const [incomingCall, setIncomingCall] = useState(null);
  const [callTarget, setCallTarget] = useState("");
  const [callStatus, setCallStatus] = useState("");
  const [muted, setMuted] = useState(false);
  const [notice, setNotice] = useState("");

  // Управление сообществом
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminUsers, setAdminUsers] = useState([]);
  const [adminSearch, setAdminSearch] = useState("");
  const [adminLoading, setAdminLoading] = useState(false);

  const isOwner = user?.role === "OWNER";
  const canModerate = isOwner || user?.role === "MODERATOR";

  const socketRef = useRef(null);
  const localStreamRef = useRef(null);
  const peerRef = useRef(null);
  const pendingCandidatesRef = useRef([]);
  const callTargetRef = useRef("");
  const callStatusRef = useRef("");

  const authHeaders = useCallback(() => ({
    Authorization: `Bearer ${token}`
  }), [token]);

  const showNotice = text => {
    setNotice(text);
    window.setTimeout(() => setNotice(""), 3500);
  };

  const logout = useCallback(() => {
    socketRef.current?.disconnect();
    socketRef.current = null;
    localStreamRef.current?.getTracks().forEach(track => track.stop());
    localStreamRef.current = null;
    peerRef.current?.close();
    peerRef.current = null;

    localStorage.removeItem("astera_token");
    localStorage.removeItem("astera_user");

    setToken("");
    setUser(null);
    setMessages([]);
    setProfile(null);
    setCallTarget("");
    setAdminOpen(false);
    callTargetRef.current = "";
  }, []);

  const endCall = useCallback((notify = true) => {
    const target = callTargetRef.current;

    if (notify && target) {
      socketRef.current?.emit("call-ended", { to: target });
    }

    peerRef.current?.close();
    peerRef.current = null;

    localStreamRef.current?.getTracks().forEach(track => track.stop());
    localStreamRef.current = null;

    pendingCandidatesRef.current = [];
    callTargetRef.current = "";
    callStatusRef.current = "";

    setCallTarget("");
    setCallStatus("");
    setIncomingCall(null);
    setMuted(false);

    const audio = document.getElementById("remote-audio");
    if (audio) {
      audio.srcObject = null;
      audio.remove();
    }
  }, []);

  async function submitAuth(event) {
    event.preventDefault();
    setAuthError("");

    try {
      const response = await fetch(`${API}/api/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Ошибка входа");
      }

      localStorage.setItem("astera_token", data.token);
      localStorage.setItem("astera_user", JSON.stringify(data.user));

      setToken(data.token);
      setUser(data.user);
    } catch (error) {
      setAuthError(error.message);
    }
  }

  useEffect(() => {
    if (!token) return;

    let cancelled = false;

    fetch(`${API}/api/profile`, { headers: authHeaders() })
      .then(async response => {
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "Ошибка профиля");
        }

        if (!cancelled) {
          setUser(data.user);
          localStorage.setItem("astera_user", JSON.stringify(data.user));
        }
      })
      .catch(() => {
        if (!cancelled) logout();
      });

    return () => {
      cancelled = true;
    };
  }, [token, authHeaders, logout]);

  // Загрузка пользователей для панели управления
  async function loadAdminUsers() {
    setAdminLoading(true);

    try {
      const response = await fetch(`${API}/api/admin/users`, {
        headers: authHeaders()
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Не удалось загрузить пользователей");
      }

      setAdminUsers(data.users || []);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setAdminLoading(false);
    }
  }

  // Выполнение действий модератора или владельца
  async function adminAction(path, method = "POST", body = {}) {
    try {
      const response = await fetch(`${API}${path}`, {
        method,
        headers: {
          ...authHeaders(),
          "Content-Type": "application/json"
        },
        body: method === "GET" ? undefined : JSON.stringify(body)
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Операция не выполнена");
      }

      showNotice(data.message || "Готово");

      if (path.includes("/messages/")) {
        const messageId = path.split("/").pop();
        setMessages(previous =>
          previous.filter(item => String(item.id) !== String(messageId))
        );
      }

      if (path.includes("/channels/")) {
        const clearedChannel = decodeURIComponent(path.split("/").pop());

        if (clearedChannel === channel) {
          setMessages([]);
        }
      }

      await loadAdminUsers();
      return true;
    } catch (error) {
      showNotice(error.message);
      return false;
    }
  }

  const createPeer = useCallback(target => {
    if (peerRef.current) peerRef.current.close();

    const peer = new RTCPeerConnection(ICE_SERVERS);
    peerRef.current = peer;

    localStreamRef.current?.getTracks().forEach(track => {
      peer.addTrack(track, localStreamRef.current);
    });

    peer.onicecandidate = event => {
      if (event.candidate) {
        socketRef.current?.emit("webrtc-ice-candidate", {
          to: target,
          candidate: event.candidate
        });
      }
    };

    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "connected") {
        callStatusRef.current = "Звонок активен";
        setCallStatus("Звонок активен");
      } else if (["failed", "disconnected"].includes(peer.connectionState)) {
        callStatusRef.current = "Соединение потеряно";
        setCallStatus("Соединение потеряно");
      }
    };

    peer.ontrack = event => {
      let audio = document.getElementById("remote-audio");

      if (!audio) {
        audio = document.createElement("audio");
        audio.id = "remote-audio";
        audio.autoplay = true;
        document.body.appendChild(audio);
      }

      audio.srcObject = event.streams[0];
      audio.play().catch(() => {});
    };

    return peer;
  }, []);

  const makeOffer = useCallback(async target => {
    try {
      const peer = createPeer(target);
      const offer = await peer.createOffer();

      await peer.setLocalDescription(offer);

      socketRef.current?.emit("webrtc-offer", {
        to: target,
        offer
      });
    } catch (error) {
      console.error(error);
      showNotice("Не удалось начать звонок");
      endCall(false);
    }
  }, [createPeer, endCall]);

  const handleOffer = useCallback(async data => {
    try {
      const target = data.from;

      callTargetRef.current = target;
      setCallTarget(target);
      setCallStatus("Подключение...");

      const peer = createPeer(target);

      await peer.setRemoteDescription(
        new RTCSessionDescription(data.offer)
      );

      const queued = [...pendingCandidatesRef.current];
      pendingCandidatesRef.current = [];

      for (const candidate of queued) {
        try {
          await peer.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (error) {
          console.warn("ICE candidate error", error);
        }
      }

      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);

      socketRef.current?.emit("webrtc-answer", {
        to: target,
        answer
      });
    } catch (error) {
      console.error(error);
      showNotice("Не удалось принять соединение");
      endCall(false);
    }
  }, [createPeer, endCall]);

  const handleAnswer = useCallback(async data => {
    try {
      if (!peerRef.current) return;

      await peerRef.current.setRemoteDescription(
        new RTCSessionDescription(data.answer)
      );

      const queued = [...pendingCandidatesRef.current];
      pendingCandidatesRef.current = [];

      for (const candidate of queued) {
        try {
          await peerRef.current.addIceCandidate(
            new RTCIceCandidate(candidate)
          );
        } catch (error) {
          console.warn("ICE candidate error", error);
        }
      }
    } catch (error) {
      console.error(error);
    }
  }, []);

  useEffect(() => {
    if (!token) return;

    const socket = io(API, {
      auth: { token },
      transports: ["websocket", "polling"]
    });

    socketRef.current = socket;

    socket.on("connect_error", error => {
      showNotice(`Ошибка подключения: ${error.message}`);
    });

    socket.on("online-users", setOnlineUsers);

    socket.on("incoming-call", data => {
      setIncomingCall(data);
    });

    socket.on("call-accepted", data => {
      if (data.from === callTargetRef.current) {
        setCallStatus("Соединение...");
        makeOffer(data.from);
      }
    });

    socket.on("call-rejected", () => {
      showNotice("Пользователь отклонил звонок");
      endCall(false);
    });

    socket.on("call-ended", () => {
      showNotice("Звонок завершён");
      endCall(false);
    });

    socket.on("webrtc-offer", handleOffer);
    socket.on("webrtc-answer", handleAnswer);

    socket.on("webrtc-ice-candidate", async data => {
      if (!data.candidate) return;

      if (peerRef.current?.remoteDescription?.type) {
        try {
          await peerRef.current.addIceCandidate(
            new RTCIceCandidate(data.candidate)
          );
        } catch (error) {
          console.warn("ICE candidate error", error);
        }
      } else {
        pendingCandidatesRef.current.push(data.candidate);
      }
    });

    // Обновление чата после действий модерации
    socket.on("message-deleted", data => {
      setMessages(previous =>
        previous.filter(item => String(item.id) !== String(data.id))
      );
    });

    socket.on("channel-deleted", data => {
      if (data.channel === channel) {
        setMessages([]);
      }
    });

    socket.on("message-error", data => {
      showNotice(data.error || "Не удалось отправить сообщение");
    });

    return () => {
      socket.disconnect();

      if (socketRef.current === socket) {
        socketRef.current = null;
      }

      endCall(false);
    };
  }, [token, makeOffer, handleOffer, handleAnswer, endCall, channel]);

  useEffect(() => {
    if (!token || !socketRef.current) return;

    const socket = socketRef.current;

    socket.emit("join-channel", channel);

    fetch(`${API}/api/messages/${encodeURIComponent(channel)}`, {
      headers: authHeaders()
    })
      .then(async response => {
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "Ошибка загрузки сообщений");
        }

        setMessages(data.messages || []);
      })
      .catch(error => showNotice(error.message));

    const onMessage = message => {
      if (message.channel === channel) {
        setMessages(previous => {
          if (previous.some(item => item.id === message.id)) {
            return previous;
          }

          return [...previous, message];
        });
      }
    };

    socket.on("new-message", onMessage);

    return () => {
      socket.off("new-message", onMessage);
    };
  }, [channel, token, authHeaders]);

  function sendMessage(event) {
    event.preventDefault();

    const text = messageText.trim();

    if (!text || !socketRef.current) return;

    socketRef.current.emit("send-message", { channel, text });
    setMessageText("");
  }

  async function openProfile(name) {
    try {
      const response = await fetch(
        `${API}/api/users/${encodeURIComponent(name)}`,
        { headers: authHeaders() }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Профиль не найден");
      }

      setProfile(data.user);
      setProfileAbout(data.user.about || "");
      setProfileStatus(data.user.status || "");
    } catch (error) {
      showNotice(error.message);
    }
  }

  async function saveProfile(event) {
    event.preventDefault();

    try {
      const response = await fetch(`${API}/api/profile`, {
        method: "PUT",
        headers: {
          ...authHeaders(),
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          about: profileAbout,
          status: profileStatus
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Не удалось сохранить профиль");
      }

      setUser(data.user);
      setProfile(data.user);
      localStorage.setItem("astera_user", JSON.stringify(data.user));

      showNotice("Профиль сохранён");
    } catch (error) {
      showNotice(error.message);
    }
  }

  async function uploadAvatar(event) {
    const file = event.target.files?.[0];

    if (!file) return;

    const formData = new FormData();
    formData.append("avatar", file);

    try {
      const response = await fetch(`${API}/api/profile/avatar`, {
        method: "POST",
        headers: authHeaders(),
        body: formData
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Ошибка загрузки аватара");
      }

      const updated = { ...user, avatar: data.avatar };

      setUser(updated);
      setProfile(updated);
      localStorage.setItem("astera_user", JSON.stringify(updated));

      showNotice("Аватар обновлён");
    } catch (error) {
      showNotice(error.message);
    }

    event.target.value = "";
  }

  async function startCall(target) {
    if (!target || target === user?.username) return;

    try {
      endCall(false);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false
      });

      localStreamRef.current = stream;
      callTargetRef.current = target;

      setCallTarget(target);
      setCallStatus("Вызов...");

      socketRef.current?.emit("call-user", { to: target });
    } catch (error) {
      console.error(error);
      showNotice("Нет доступа к микрофону. Проверь разрешения браузера.");
      endCall(false);
    }
  }

  function acceptCall() {
    if (!incomingCall) return;

    const target = incomingCall.from;

    callTargetRef.current = target;
    setCallTarget(target);
    setCallStatus("Подключение...");
    setIncomingCall(null);

    navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      .then(stream => {
        localStreamRef.current = stream;
        socketRef.current?.emit("call-accepted", { to: target });
      })
      .catch(error => {
        console.error(error);
        socketRef.current?.emit("call-rejected", { to: target });
        showNotice("Нет доступа к микрофону");
        endCall(false);
      });
  }

  function rejectCall() {
    if (incomingCall) {
      socketRef.current?.emit("call-rejected", {
        to: incomingCall.from
      });
    }

    setIncomingCall(null);
  }

  function toggleMute() {
    const next = !muted;

    localStreamRef.current?.getAudioTracks().forEach(track => {
      track.enabled = !next;
    });

    setMuted(next);
  }

  if (!token || !user) {
    return (
      <main className="auth-screen">
        <form className="auth-card" onSubmit={submitAuth}>
          <div className="brand-mark">A</div>
          <h1>ASTERA</h1>
          <p>Твоя связь. Твоё пространство.</p>

          <label>Имя пользователя</label>
          <input
            value={username}
            onChange={event => setUsername(event.target.value)}
            minLength={3}
            maxLength={24}
            required
            autoComplete="username"
            placeholder="Username"
          />

          <label>Пароль</label>
          <input
            type="password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            minLength={6}
            required
            autoComplete={authMode === "login" ? "current-password" : "new-password"}
            placeholder="Пароль"
          />

          {authError && <p className="error-text">{authError}</p>}

          <button className="primary-button" type="submit">
            {authMode === "login" ? "Войти" : "Создать аккаунт"}
          </button>

          <button
            className="text-button"
            type="button"
            onClick={() => {
              setAuthMode(authMode === "login" ? "register" : "login");
              setAuthError("");
            }}
          >
            {authMode === "login"
              ? "Создать аккаунт"
              : "У меня уже есть аккаунт"}
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark small">A</div>
          <span>ASTERA</span>
        </div>

        <button
          className="my-profile"
          onClick={() => openProfile(user.username)}
        >
          <Avatar user={user} size={44} />
          <span>
            <strong>{user.username}</strong>
            <small>{ROLE_NAMES[user.role] || "Мой профиль"}</small>
          </span>
        </button>

        {canModerate && (
          <button
            className="owner-console-button"
            onClick={() => {
              setAdminOpen(true);
              loadAdminUsers();
            }}
          >
            {isOwner ? "👑 OWNER CONSOLE" : "🛡 MODERATOR"}
          </button>
        )}

        <h3>КАНАЛЫ</h3>

        <nav className="channel-list">
          {CHANNELS.map(item => (
            <button
              key={item}
              className={channel === item ? "channel active" : "channel"}
              onClick={() => setChannel(item)}
            >
              <span>#</span> {item}
            </button>
          ))}
        </nav>

        <h3>В СЕТИ · {onlineUsers.length}</h3>

        <div className="online-list">
          {onlineUsers
            .filter(name => name !== user.username)
            .map(name => (
              <div className="online-user" key={name}>
                <button
                  className="online-name"
                  onClick={() => openProfile(name)}
                >
                  <span className="online-dot" />
                  {name}
                </button>

                <button
                  className="call-small"
                  title={`Позвонить ${name}`}
                  onClick={() => startCall(name)}
                >
                  <span>☎</span>
                </button>
              </div>
            ))}

          {onlineUsers.length <= 1 && (
            <small className="muted">Пока никого нет</small>
          )}
        </div>

        <button className="logout-button" onClick={logout}>
          Выйти
        </button>
      </aside>

      <section className="chat-panel">
        <header className="chat-header">
          <div>
            <h2># {channel}</h2>
            <p>Общайся с сообществом ASTERA</p>
          </div>

          <span className="connection-label">
            <i /> Подключено
          </span>
        </header>

        <div className="messages">
          {messages.map(message => (
            <article className="message" key={message.id}>
              <Avatar
                user={{
                  username: message.username,
                  avatar: message.avatar
                }}
                size={40}
                onClick={() => openProfile(message.username)}
              />

              <div className="message-content">
                <div className="message-meta">
                  <button onClick={() => openProfile(message.username)}>
                    {message.username}
                  </button>

                  {message.role && ROLE_NAMES[message.role] && (
                    <span className={`role-badge role-${message.role.toLowerCase()}`}>
                      {ROLE_NAMES[message.role]}
                    </span>
                  )}

                  <time>{message.created_at}</time>

                  {canModerate && (
                    <button
                      className="message-delete-button"
                      title="Удалить сообщение"
                      onClick={() => {
                        if (window.confirm("Удалить это сообщение?")) {
                          adminAction(
                            `/api/admin/messages/${message.id}`,
                            "DELETE"
                          );
                        }
                      }}
                    >
                      Удалить
                    </button>
                  )}
                </div>

                <p>{message.text}</p>
              </div>
            </article>
          ))}

          {messages.length === 0 && (
            <div className="empty-chat">
              Пока нет сообщений. Начни разговор!
            </div>
          )}
        </div>

        <form className="message-form" onSubmit={sendMessage}>
          <input
            value={messageText}
            onChange={event => setMessageText(event.target.value)}
            placeholder={`Написать в #${channel}...`}
            maxLength={2000}
          />

          <button className="primary-button" type="submit">
            Отправить
          </button>
        </form>
      </section>

      {/* Панель управления */}
      {adminOpen && canModerate && (
        <div
          className="modal-backdrop"
          onClick={() => setAdminOpen(false)}
        >
          <section
            className="admin-modal"
            onClick={event => event.stopPropagation()}
          >
            <div className="admin-header">
              <div>
                <h2>{isOwner ? "👑 OWNER CONSOLE" : "🛡 MODERATOR"}</h2>
                <p>Управление сообществом ASTERA</p>
              </div>

              <button
                className="modal-close"
                onClick={() => setAdminOpen(false)}
              >
                ×
              </button>
            </div>

            <input
              className="admin-search"
              placeholder="Поиск пользователя..."
              value={adminSearch}
              onChange={event => setAdminSearch(event.target.value)}
            />

            <button
              className="primary-button"
              onClick={loadAdminUsers}
              disabled={adminLoading}
            >
              {adminLoading ? "Загрузка..." : "Обновить список"}
            </button>

            <div className="admin-users">
              {adminUsers
                .filter(item =>
                  item.username.toLowerCase().includes(adminSearch.toLowerCase())
                )
                .map(item => (
                  <article className="admin-user" key={item.id}>
                    <div className="admin-user-info">
                      <strong>{item.username}</strong>

                      <span>
                        {ROLE_NAMES[item.role] || "USER"}
                      </span>

                      {Number(item.banned) === 1 && (
                        <span className="admin-banned">
                          ЗАБЛОКИРОВАН
                        </span>
                      )}

                      {item.muted_until > Date.now() && (
                        <span className="admin-muted">
                          В МУТЕ
                        </span>
                      )}
                    </div>

                    <div className="admin-actions">
                      {Number(item.banned) === 1 ? (
                        <button
                          onClick={() =>
                            adminAction(`/api/admin/users/${item.id}/unban`)
                          }
                        >
                          Разбанить
                        </button>
                      ) : (
                        isOwner &&
                        item.role !== "OWNER" && (
                          <button
                            className="danger-button"
                            onClick={() => {
                              const reason = window.prompt("Причина бана:");

                              if (reason !== null) {
                                adminAction(
                                  `/api/admin/users/${item.id}/ban`,
                                  "POST",
                                  { reason }
                                );
                              }
                            }}
                          >
                            Бан
                          </button>
                        )
                      )}

                      {item.muted_until > Date.now() ? (
                        <button
                          onClick={() =>
                            adminAction(`/api/admin/users/${item.id}/unmute`)
                          }
                        >
                          Снять мут
                        </button>
                      ) : (
                        item.role !== "OWNER" && (
                          <button
                            onClick={() => {
                              const minutes = Number(
                                window.prompt("На сколько минут замутить?", "10")
                              );

                              if (
                                Number.isInteger(minutes) &&
                                minutes > 0 &&
                                minutes <= 10080
                              ) {
                                adminAction(
                                  `/api/admin/users/${item.id}/mute`,
                                  "POST",
                                  {
                                    minutes,
                                    reason: "Нарушение правил"
                                  }
                                );
                              } else if (!Number.isNaN(minutes)) {
                                showNotice("Укажи число от 1 до 10080 минут");
                              }
                            }}
                          >
                            Мут
                          </button>
                        )
                      )}

                      {isOwner && item.role !== "OWNER" && (
                        <select
                          value={item.role}
                          onChange={event =>
                            adminAction(
                              `/api/admin/users/${item.id}/role`,
                              "PUT",
                              { role: event.target.value }
                            )
                          }
                        >
                          <option value="USER">USER</option>
                          <option value="MODERATOR">MODERATOR</option>
                          <option value="BETA_TESTER">BETA TESTER</option>
                          <option value="VERIFIED">VERIFIED</option>
                        </select>
                      )}
                    </div>
                  </article>
                ))}

              {!adminLoading && adminUsers.length === 0 && (
                <p className="muted">
                  Пользователей пока нет или список не загружен.
                </p>
              )}
            </div>

            <div className="admin-channel-actions">
              <h3>Управление каналами</h3>
              <p>Очистка канала удалит все сообщения в нём.</p>

              {CHANNELS.map(item => (
                <button
                  className="danger-button"
                  key={item}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Удалить все сообщения из #${item}?`
                      )
                    ) {
                      adminAction(
                        `/api/admin/channels/${encodeURIComponent(item)}`,
                        "DELETE"
                      );
                    }
                  }}
                >
                  Очистить #{item}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {profile && (
        <div
          className="modal-backdrop"
          onClick={() => setProfile(null)}
        >
          <section
            className="profile-modal"
            onClick={event => event.stopPropagation()}
          >
            <button
              className="modal-close"
              onClick={() => setProfile(null)}
            >
              ×
            </button>

            <Avatar user={profile} size={88} />

            <h2>{profile.username}</h2>

            {profile.role && ROLE_NAMES[profile.role] && (
              <span className={`role-badge role-${profile.role.toLowerCase()}`}>
                {ROLE_NAMES[profile.role]}
              </span>
            )}

            <p className="profile-status">
              {profile.status || "Без статуса"}
            </p>

            {profile.username === user.username ? (
              <form className="profile-form" onSubmit={saveProfile}>
                <label>Статус</label>

                <input
                  value={profileStatus}
                  onChange={event => setProfileStatus(event.target.value)}
                  maxLength={80}
                  placeholder="Твой статус"
                />

                <label>О себе</label>

                <textarea
                  value={profileAbout}
                  onChange={event => setProfileAbout(event.target.value)}
                  maxLength={300}
                  placeholder="Расскажи о себе"
                />

                <label className="upload-button">
                  Изменить аватар
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={uploadAvatar}
                  />
                </label>

                <button className="primary-button" type="submit">
                  Сохранить профиль
                </button>
              </form>
            ) : (
              <>
                <p>
                  {profile.about ||
                    "Пользователь пока ничего не рассказал о себе."}
                </p>

                <button
                  className="primary-button"
                  onClick={() => startCall(profile.username)}
                >
                  Позвонить
                </button>
              </>
            )}
          </section>
        </div>
      )}

      {incomingCall && (
        <div className="modal-backdrop">
          <section className="call-modal">
            <div className="call-icon">☎</div>
            <h2>Входящий звонок</h2>
            <p>{incomingCall.from} звонит тебе</p>

            <div className="call-actions">
              <button className="accept-button" onClick={acceptCall}>
                Принять
              </button>

              <button className="reject-button" onClick={rejectCall}>
                Отклонить
              </button>
            </div>
          </section>
        </div>
      )}

      {callTarget && (
        <div className="call-widget">
          <div className="call-widget-info">
            <span className="call-live-dot" />

            <div>
              <strong>{callTarget}</strong>
              <small>{callStatus || "Соединение..."}</small>
            </div>
          </div>

          <button onClick={toggleMute}>
            {muted ? "Включить микрофон" : "Выключить микрофон"}
          </button>

          <button
            className="hangup-button"
            onClick={() => endCall(true)}
          >
            Завершить
          </button>
        </div>
      )}

      {notice && <div className="toast">{notice}</div>}
    </main>
  );
}