
import React, { useEffect, useState, useRef } from "react";
import { io } from "socket.io-client";

const API = "http://localhost:3000";

export default function App() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [currentUser, setCurrentUser] = useState("");
  const [isRegister, setIsRegister] = useState(true);
  const [error, setError] = useState("");
  const [channel, setChannel] = useState("general");
  const [messages, setMessages] = useState([]);
  const [message, setMessage] = useState("");
  const [profile, setProfile] = useState({
    username: "",
    avatar: null,
    status: "На связи",
    about: ""
  });
  const [showProfile, setShowProfile] = useState(false);
  const [uploading, setUploading] = useState(false);
  const socketRef = useRef(null);
  const fileRef = useRef(null);

  const authHeaders = {
    Authorization: `Bearer ${token}`
  };

  useEffect(() => {
    if (!token) return;

    fetch(`${API}/api/profile`, {
      headers: authHeaders
    })
      .then(res => res.json())
      .then(data => {
        if (data.username) setProfile(data);
      })
      .catch(() => setError("Не удалось загрузить профиль"));
  }, [token]);

  useEffect(() => {
    if (!token) return;

    const socket = io(API);
    socketRef.current = socket;

    socket.emit("join-channel", channel);

    fetch(`${API}/api/messages/${channel}`)
      .then(res => res.json())
      .then(setMessages)
      .catch(() => setError("Не удалось загрузить сообщения"));

    socket.on("new-message", newMessage => {
      if (newMessage.channel === channel) {
        setMessages(old => [...old, newMessage]);
      }
    });

    return () => socket.disconnect();
  }, [token, channel]);

  async function handleAuth(event) {
    event.preventDefault();
    setError("");

    try {
      const endpoint = isRegister ? "register" : "login";
      const response = await fetch(`${API}/api/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.error);

      setToken(data.token);
      setCurrentUser(data.username);
    } catch (err) {
      setError(err.message || "Ошибка подключения");
    }
  }

  async function uploadAvatar(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setError("Выбери изображение");
      return;
    }

    const formData = new FormData();
    formData.append("avatar", file);

    setUploading(true);
    setError("");

    try {
      const response = await fetch(`${API}/api/profile/avatar`, {
        method: "POST",
        headers: authHeaders,
        body: formData
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.error);

      setProfile(old => ({ ...old, avatar: data.avatar }));
    } catch (err) {
      setError(err.message || "Не удалось загрузить аватар");
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }

  async function saveProfile() {
    try {
      const response = await fetch(`${API}/api/profile`, {
        method: "PUT",
        headers: {
          ...authHeaders,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          status: profile.status,
          about: profile.about
        })
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error);

      setShowProfile(false);
    } catch (err) {
      setError(err.message || "Не удалось сохранить профиль");
    }
  }

  function sendMessage(event) {
    event.preventDefault();
    if (!message.trim() || !socketRef.current) return;

    socketRef.current.emit("send-message", {
      username: currentUser,
      channel,
      content: message.trim()
    });

    setMessage("");
  }

  function logout() {
    socketRef.current?.disconnect();
    setToken("");
    setCurrentUser("");
    setMessages([]);
    setProfile({
      username: "",
      avatar: null,
      status: "На связи",
      about: ""
    });
  }

  function avatarUrl() {
    return profile.avatar ? `${API}${profile.avatar}` : null;
  }

  if (!token) {
    return (
      <main className="auth-page">
        <div className="auth-card">
          <div className="logo">✦ ASTERA</div>
          <p className="slogan">YOUR WORLD. YOUR COMMUNITY.</p>
          <h1>{isRegister ? "Создать аккаунт" : "С возвращением"}</h1>
          <p className="subtitle">Добро пожаловать в свою вселенную</p>

          <form onSubmit={handleAuth}>
            <label>Имя пользователя</label>
            <input
              value={username}
              onChange={e => setUsername(e.target.value)}
              placeholder="Твоё имя"
              required
            />

            <label>Пароль</label>
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="Минимум 6 символов"
              minLength={6}
              required
            />

            {error && <div className="error">{error}</div>}

            <button type="submit">
              {isRegister ? "Создать аккаунт" : "Войти"}
            </button>
          </form>

          <p className="switch-auth">
            {isRegister ? "Уже есть аккаунт?" : "Ещё нет аккаунта?"}
            <span onClick={() => {
              setIsRegister(!isRegister);
              setError("");
            }}>
              {isRegister ? " Войти" : " Регистрация"}
            </span>
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="app-layout">
      <aside className="sidebar">
        <div className="logo">✦ ASTERA</div>
        <p className="sidebar-caption">ТВОЯ ВСЕЛЕННАЯ</p>

        <div className="section-title">ТЕКСТОВЫЕ КАНАЛЫ</div>

        {["general", "gaming", "memes", "music"].map(item => (
          <button
            key={item}
            className={`channel ${channel === item ? "active" : ""}`}
            onClick={() => setChannel(item)}
          >
            # {item}
          </button>
        ))}

        <div className="user-panel">
          <div className="avatar">
            {avatarUrl()
              ? <img src={avatarUrl()} alt="Аватар" />
              : currentUser[0]?.toUpperCase()}
          </div>

          <div className="user-info">
            <strong>{currentUser}</strong>
            <small>{profile.status || "На связи"}</small>
          </div>

          <button className="logout" onClick={logout}>↪</button>
        </div>

        <button className="channel" onClick={() => setShowProfile(true)}>
          ⚙ Мой профиль
        </button>
      </aside>

      <section className="chat">
        <header className="chat-header">
          <div>
            <h2># {channel}</h2>
            <small>Добро пожаловать в ASTERA</small>
          </div>
        </header>

        <div className="messages">
          {messages.map(msg => (
            <article className="message" key={msg.id}>
              <div className="avatar">
                {msg.username?.[0]?.toUpperCase()}
              </div>
              <div>
                <strong>{msg.username}</strong>
                <p>{msg.content}</p>
              </div>
            </article>
          ))}
        </div>

        <form className="message-form" onSubmit={sendMessage}>
          <input
            value={message}
            onChange={e => setMessage(e.target.value)}
            placeholder={`Написать в #${channel}...`}
          />
          <button type="submit">➤</button>
        </form>
      </section>

      {showProfile && (
        <div className="profile-overlay">
          <div className="profile-card">
            <button
              className="profile-close"
              onClick={() => setShowProfile(false)}
            >
              ×
            </button>

            <h2>Мой профиль</h2>

            <div className="profile-avatar">
              {avatarUrl()
                ? <img src={avatarUrl()} alt="Аватар" />
                : currentUser[0]?.toUpperCase()}
            </div>

            <h3>{currentUser}</h3>

            <button
              className="profile-button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
            >
              {uploading ? "Загрузка..." : "Выбрать фотографию с ПК"}
            </button>

            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={uploadAvatar}
            />

            <label>Мой статус</label>
            <select
              value={profile.status}
              onChange={e => setProfile(old => ({
                ...old,
                status: e.target.value
              }))}
            >
              <option>На связи</option>
              <option>Играю</option>
              <option>Не беспокоить</option>
              <option>Отошёл</option>
              <option>Невидимый</option>
            </select>

            <label>О себе</label>
            <textarea
              value={profile.about}
              onChange={e => setProfile(old => ({
                ...old,
                about: e.target.value
              }))}
              placeholder="Расскажи немного о себе..."
              maxLength={300}
              rows={4}
            />

            {error && <div className="error">{error}</div>}

            <button className="profile-button" onClick={saveProfile}>
              Сохранить профиль
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
