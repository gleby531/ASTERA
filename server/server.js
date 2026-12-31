
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const Database = require("better-sqlite3");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;
const JWT_SECRET =
  process.env.JWT_SECRET || "astera-local-development-secret";
const CLIENT_ORIGIN =
  process.env.CORS_ORIGIN || "http://localhost:5173";
const OWNER_USERNAME = String(process.env.OWNER_USERNAME || "").trim();

const DATA_DIR = process.env.ASTERA_DATA_DIR || __dirname;
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "astera.db"));

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    avatar TEXT DEFAULT '',
    about TEXT DEFAULT '',
    status TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    channel TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`)
    .all()
    .map(item => item.name);

  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

addColumnIfMissing("users", "avatar", "TEXT DEFAULT ''");
addColumnIfMissing("users", "about", "TEXT DEFAULT ''");
addColumnIfMissing("users", "status", "TEXT DEFAULT ''");
addColumnIfMissing("users", "role", "TEXT DEFAULT 'USER'");
addColumnIfMissing("users", "banned", "INTEGER DEFAULT 0");
addColumnIfMissing("users", "ban_reason", "TEXT DEFAULT ''");
addColumnIfMissing("users", "banned_at", "TEXT DEFAULT ''");
addColumnIfMissing("users", "muted_until", "INTEGER DEFAULT 0");
addColumnIfMissing("users", "mute_reason", "TEXT DEFAULT ''");

const corsOptions = {
  origin: CLIENT_ORIGIN.split(",").map(value => value.trim()),
  credentials: true
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "2mb" }));
app.use("/uploads", express.static(UPLOAD_DIR));

const io = new Server(server, {
  cors: {
    origin: corsOptions.origin,
    methods: ["GET", "POST"],
    credentials: true
  }
});

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, UPLOAD_DIR);
  },
  filename: (_req, file, callback) => {
    const ext = path.extname(file.originalname).toLowerCase();
    callback(
      null,
      `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`
    );
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif"
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      return callback(
        new Error("Only JPG, PNG, WEBP and GIF images are allowed")
      );
    }

    callback(null, true);
  }
});

// ROLES

function getRole(user) {
  if (
    OWNER_USERNAME &&
    user.username.toLowerCase() === OWNER_USERNAME.toLowerCase()
  ) {
    return "OWNER";
  }

  return user.role || "USER";
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    avatar: user.avatar || "",
    about: user.about || "",
    status: user.status || "",
    role: getRole(user),
    mutedUntil: user.muted_until || 0
  };
}

function createToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

// AUTHENTICATION

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  try {
    const decoded = jwt.verify(token, JWT_SECRET);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(decoded.id);

    if (!user) {
      return res.status(401).json({ error: "Пользователь не найден" });
    }

    if (user.banned) {
      return res.status(403).json({
        error: "Ваш аккаунт заблокирован",
        reason: user.ban_reason || ""
      });
    }

    req.user = {
      id: user.id,
      username: user.username,
      role: getRole(user)
    };

    next();
  } catch {
    return res.status(401).json({ error: "Unauthorized" });
  }
}

function ownerOnly(req, res, next) {
  if (req.user.role !== "OWNER") {
    return res.status(403).json({
      error: "Только владелец ASTERA может выполнять это действие"
    });
  }

  next();
}

function moderatorOnly(req, res, next) {
  if (!["OWNER", "MODERATOR"].includes(req.user.role)) {
    return res.status(403).json({
      error: "Недостаточно прав"
    });
  }

  next();
}

// HEALTH

app.get("/", (_req, res) => {
  res.json({ name: "ASTERA", status: "online" });
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

// REGISTRATION

app.post("/api/register", async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      return res.status(400).json({
        error: "Имя должно содержать 3–24 символа: английские буквы, цифры или _"
      });
    }

    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({
        error: "Пароль должен содержать от 6 до 128 символов"
      });
    }

    const existingUser = db.prepare(
      "SELECT id FROM users WHERE username = ? COLLATE NOCASE"
    ).get(username);

    if (existingUser) {
      return res.status(409).json({
        error: "Это имя пользователя уже занято. Выбери другое."
      });
    }

    const hash = await bcrypt.hash(password, 12);

    const result = db.prepare(
      "INSERT INTO users (username, password) VALUES (?, ?)"
    ).run(username, hash);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(result.lastInsertRowid);

    return res.status(201).json({
      token: createToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    console.error("Registration error:", error);

    return res.status(500).json({
      error: "Не удалось зарегистрироваться. Попробуй позже."
    });
  }
});

// LOGIN

app.post("/api/login", async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");

    const user = db.prepare(
      "SELECT * FROM users WHERE username = ? COLLATE NOCASE"
    ).get(username);

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        error: "Неверное имя пользователя или пароль"
      });
    }

    if (user.banned) {
      return res.status(403).json({
        error: "Ваш аккаунт заблокирован",
        reason: user.ban_reason || ""
      });
    }

    return res.json({
      token: createToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({ error: "Ошибка входа" });
  }
});

// PROFILE

app.get("/api/profile", auth, (req, res) => {
  const user = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(req.user.id);

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  res.json({ user: publicUser(user) });
});

app.get("/api/users/:username", auth, (req, res) => {
  const user = db.prepare(`
    SELECT *
    FROM users
    WHERE username = ? COLLATE NOCASE
  `).get(req.params.username);

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  res.json({ user: publicUser(user) });
});

app.put("/api/profile", auth, (req, res) => {
  const about = String(req.body?.about || "").slice(0, 300);
  const status = String(req.body?.status || "").slice(0, 80);

  db.prepare(
    "UPDATE users SET about = ?, status = ? WHERE id = ?"
  ).run(about, status, req.user.id);

  const user = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(req.user.id);

  res.json({ user: publicUser(user) });
});

// AVATAR UPLOAD

app.post("/api/profile/avatar", auth, (req, res) => {
  upload.single("avatar")(req, res, error => {
    if (error) {
      return res.status(400).json({ error: error.message });
    }

    if (!req.file) {
      return res.status(400).json({ error: "Choose an image" });
    }

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(req.user.id);

    if (user?.avatar) {
      const oldFile = path.join(
        UPLOAD_DIR,
        path.basename(user.avatar)
      );

      if (fs.existsSync(oldFile)) {
        fs.unlinkSync(oldFile);
      }
    }

    const avatar = `/uploads/${req.file.filename}`;

    db.prepare(
      "UPDATE users SET avatar = ? WHERE id = ?"
    ).run(avatar, req.user.id);

    res.json({ avatar });
  });
});

// OWNER CONSOLE AND MODERATION

// Список пользователей для владельца и модераторов.
app.get("/api/admin/users", auth, moderatorOnly, (_req, res) => {
  const users = db.prepare(`
    SELECT id, username, avatar, role, banned,
           ban_reason, banned_at, muted_until, mute_reason
    FROM users
    ORDER BY id DESC
  `).all().map(user => ({
    ...user,
    role: getRole(user)
  }));

  res.json({ users });
});

// Назначение ролей доступно только владельцу.
// OWNER нельзя выдать через этот endpoint.
app.put("/api/admin/users/:id/role", auth, ownerOnly, (req, res) => {
  const userId = Number(req.params.id);
  const role = String(req.body?.role || "").toUpperCase();

  const allowedRoles = [
    "USER",
    "MODERATOR",
    "BETA_TESTER",
    "VERIFIED"
  ];

  if (!Number.isInteger(userId) || userId < 1) {
    return res.status(400).json({ error: "Некорректный ID" });
  }

  if (!allowedRoles.includes(role)) {
    return res.status(400).json({ error: "Недопустимая роль" });
  }

  const target = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(userId);

  if (!target) {
    return res.status(404).json({ error: "Пользователь не найден" });
  }

  if (getRole(target) === "OWNER") {
    return res.status(403).json({
      error: "Нельзя изменить роль владельца"
    });
  }

  db.prepare(
    "UPDATE users SET role = ? WHERE id = ?"
  ).run(role, userId);

  const updated = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(userId);

  res.json({
    success: true,
    user: publicUser(updated)
  });
});

// Бан — только владелец.
app.post("/api/admin/users/:id/ban", auth, ownerOnly, (req, res) => {
  const userId = Number(req.params.id);
  const reason = String(req.body?.reason || "Нарушение правил").slice(0, 300);

  const target = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(userId);

  if (!target) {
    return res.status(404).json({ error: "Пользователь не найден" });
  }

  if (getRole(target) === "OWNER") {
    return res.status(403).json({
      error: "Нельзя заблокировать владельца"
    });
  }

  db.prepare(`
    UPDATE users
    SET banned = 1, ban_reason = ?, banned_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(reason, userId);

  const socketId = onlineUsers.get(target.username);

  if (socketId) {
    io.to(socketId).emit("account-banned", { reason });
    io.sockets.sockets.get(socketId)?.disconnect(true);
  }

  res.json({ success: true, message: "Пользователь заблокирован" });
});

// Разбан — владелец ИЛИ модератор.
app.post("/api/admin/users/:id/unban", auth, moderatorOnly, (req, res) => {
  const userId = Number(req.params.id);

  const target = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(userId);

  if (!target) {
    return res.status(404).json({ error: "Пользователь не найден" });
  }

  db.prepare(`
    UPDATE users
    SET banned = 0, ban_reason = '', banned_at = ''
    WHERE id = ?
  `).run(userId);

  res.json({ success: true, message: "Пользователь разблокирован" });
});

// Мут — владелец ИЛИ модератор.
// minutes: продолжительность мута в минутах.
app.post("/api/admin/users/:id/mute", auth, moderatorOnly, (req, res) => {
  const userId = Number(req.params.id);
  const minutes = Number(req.body?.minutes);
  const reason = String(req.body?.reason || "Нарушение правил").slice(0, 300);

  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
    return res.status(400).json({
      error: "Укажи длительность от 1 минуты до 7 дней"
    });
  }

  const target = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(userId);

  if (!target) {
    return res.status(404).json({ error: "Пользователь не найден" });
  }

  if (getRole(target) === "OWNER") {
    return res.status(403).json({
      error: "Нельзя замутить владельца"
    });
  }

  const mutedUntil = Date.now() + minutes * 60 * 1000;

  db.prepare(`
    UPDATE users
    SET muted_until = ?, mute_reason = ?
    WHERE id = ?
  `).run(mutedUntil, reason, userId);

  res.json({
    success: true,
    mutedUntil,
    message: "Пользователь замучен"
  });
});

// Снять мут — владелец ИЛИ модератор.
app.post("/api/admin/users/:id/unmute", auth, moderatorOnly, (req, res) => {
  const userId = Number(req.params.id);

  const target = db.prepare(
    "SELECT id FROM users WHERE id = ?"
  ).get(userId);

  if (!target) {
    return res.status(404).json({ error: "Пользователь не найден" });
  }

  db.prepare(`
    UPDATE users
    SET muted_until = 0, mute_reason = ''
    WHERE id = ?
  `).run(userId);

  res.json({ success: true, message: "Мут снят" });
});

// Удаление отдельного сообщения.
app.delete("/api/admin/messages/:id", auth, moderatorOnly, (req, res) => {
  const messageId = Number(req.params.id);

  const message = db.prepare(
    "SELECT * FROM messages WHERE id = ?"
  ).get(messageId);

  if (!message) {
    return res.status(404).json({ error: "Сообщение не найдено" });
  }

  db.prepare("DELETE FROM messages WHERE id = ?").run(messageId);

  io.to(message.channel).emit("message-deleted", {
    id: messageId,
    channel: message.channel
  });

  res.json({ success: true });
});

// Удаление всей ветки/канала вместе с сообщениями.
app.delete("/api/admin/channels/:channel", auth, moderatorOnly, (req, res) => {
  const channel = String(req.params.channel || "").slice(0, 40);

  if (!channel) {
    return res.status(400).json({ error: "Некорректная ветка" });
  }

  const result = db.prepare(
    "DELETE FROM messages WHERE channel = ?"
  ).run(channel);

  io.to(channel).emit("channel-deleted", { channel });

  res.json({
    success: true,
    deletedMessages: result.changes
  });
});

// MESSAGES

app.get("/api/messages/:channel", auth, (req, res) => {
  const channel = String(req.params.channel || "").slice(0, 40);

  const messages = db.prepare(`
    SELECT
      messages.id,
      messages.username,
      messages.channel,
      messages.text,
      messages.created_at,
      users.avatar
    FROM messages
    LEFT JOIN users
      ON users.username = messages.username
    WHERE messages.channel = ?
    ORDER BY messages.id DESC
    LIMIT 100
  `).all(channel).reverse();

  res.json({ messages });
});

// SOCKET.IO

const onlineUsers = new Map();

function emitOnlineUsers() {
  io.emit("online-users", Array.from(onlineUsers.keys()));
}

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Authentication required"));
    }

    const decoded = jwt.verify(token, JWT_SECRET);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(decoded.id);

    if (!user || user.banned) {
      return next(new Error("Account unavailable"));
    }

    socket.user = {
      id: user.id,
      username: user.username
    };

    next();
  } catch {
    next(new Error("Invalid or expired token"));
  }
});

io.on("connection", socket => {
  const username = socket.user.username;

  onlineUsers.set(username, socket.id);
  emitOnlineUsers();

  socket.on("join-channel", channel => {
    const safeChannel = String(channel || "").slice(0, 40);

    if (!safeChannel) return;

    for (const room of socket.rooms) {
      if (room !== socket.id) {
        socket.leave(room);
      }
    }

    socket.join(safeChannel);
  });

  socket.on("send-message", data => {
    const channel = String(data?.channel || "").slice(0, 40);
    const message = String(data?.text || "").trim().slice(0, 2000);

    if (!channel || !message) return;

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(socket.user.id);

    if (!user || user.banned) {
      socket.emit("message-error", {
        error: "Аккаунт заблокирован"
      });
      return;
    }

    if (user.muted_until && user.muted_until > Date.now()) {
      socket.emit("message-error", {
        error: "Вы временно не можете отправлять сообщения",
        mutedUntil: user.muted_until,
        reason: user.mute_reason || ""
      });
      return;
    }

    const result = db.prepare(
      "INSERT INTO messages (username, channel, text) VALUES (?, ?, ?)"
    ).run(username, channel, message);

    const saved = db.prepare(`
      SELECT id, username, channel, text, created_at
      FROM messages
      WHERE id = ?
    `).get(result.lastInsertRowid);

    io.to(channel).emit("new-message", {
      ...saved,
      avatar: user.avatar || ""
    });
  });

  const relayEvents = [
    "call-user",
    "call-accepted",
    "call-rejected",
    "call-ended",
    "webrtc-offer",
    "webrtc-answer",
    "webrtc-ice-candidate"
  ];

  for (const event of relayEvents) {
    socket.on(event, data => {
      const target = String(data?.to || "");
      const targetSocketId = onlineUsers.get(target);

      if (!targetSocketId) return;

      io.to(targetSocketId).emit(
        event === "call-user" ? "incoming-call" : event,
        {
          ...data,
          from: username,
          to: target
        }
      );
    });
  }

  socket.on("disconnect", () => {
    if (onlineUsers.get(username) === socket.id) {
      onlineUsers.delete(username);
      emitOnlineUsers();
    }
  });
});

// SERVER START

server.listen(PORT, () => {
  console.log(`ASTERA server running on port ${PORT}`);
  console.log(`Database: ${path.join(DATA_DIR, "astera.db")}`);
  console.log(`Uploads: ${UPLOAD_DIR}`);

  if (OWNER_USERNAME) {
    console.log(`Owner account configured: ${OWNER_USERNAME}`);
  } else {
    console.warn("OWNER_USERNAME is not configured!");
  }
});

// SHUTDOWN

function shutdown() {
  io.close();

  try {
    db.close();
  } catch (error) {
    console.error("Database shutdown error:", error);
  }

  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
