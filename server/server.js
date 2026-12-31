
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

const userColumns = db
  .prepare("PRAGMA table_info(users)")
  .all()
  .map(column => column.name);

for (const [name, definition] of [
  ["avatar", "TEXT DEFAULT ''"],
  ["about", "TEXT DEFAULT ''"],
  ["status", "TEXT DEFAULT ''"]
]) {
  if (!userColumns.includes(name)) {
    db.exec(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
  }
}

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
  limits: {
    fileSize: 3 * 1024 * 1024
  },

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

function createToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username
    },
    JWT_SECRET,
    {
      expiresIn: "7d"
    }
  );
}

function auth(req, res, next) {
  const header = req.headers.authorization || "";

  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    avatar: user.avatar || "",
    about: user.about || "",
    status: user.status || ""
  };
}

// HEALTH

app.get("/", (_req, res) => {
  res.json({
    name: "ASTERA",
    status: "online"
  });
});

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok"
  });
});

// REGISTRATION

app.post("/api/register", async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      return res.status(400).json({
        error:
          "Имя должно содержать 3–24 символа: английские буквы, цифры или _"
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
    if (
      error.code === "SQLITE_CONSTRAINT_UNIQUE" ||
      String(error.message).includes("UNIQUE")
    ) {
      return res.status(409).json({
        error: "Это имя пользователя уже занято. Выбери другое."
      });
    }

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

    return res.json({
      token: createToken(user),
      user: publicUser(user)
    });

  } catch (error) {
    console.error("Login error:", error);

    return res.status(500).json({
      error: "Ошибка входа"
    });
  }
});

// PROFILE

app.get("/api/profile", auth, (req, res) => {
  const user = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(req.user.id);

  if (!user) {
    return res.status(404).json({
      error: "User not found"
    });
  }

  res.json({
    user: publicUser(user)
  });
});

app.get("/api/users/:username", auth, (req, res) => {
  const user = db.prepare(`
    SELECT id, username, avatar, about, status
    FROM users
    WHERE username = ? COLLATE NOCASE
  `).get(req.params.username);

  if (!user) {
    return res.status(404).json({
      error: "User not found"
    });
  }

  res.json({
    user: publicUser(user)
  });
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

  res.json({
    user: publicUser(user)
  });
});

// AVATAR UPLOAD

app.post("/api/profile/avatar", auth, (req, res) => {
  upload.single("avatar")(req, res, error => {
    if (error) {
      return res.status(400).json({
        error: error.message
      });
    }

    if (!req.file) {
      return res.status(400).json({
        error: "Choose an image"
      });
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

    res.json({
      avatar
    });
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

  res.json({
    messages
  });
});

// SOCKET.IO

const onlineUsers = new Map();

function emitOnlineUsers() {
  io.emit(
    "online-users",
    Array.from(onlineUsers.keys())
  );
}

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Authentication required"));
    }

    socket.user = jwt.verify(token, JWT_SECRET);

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
      "SELECT avatar FROM users WHERE id = ?"
    ).get(socket.user.id);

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
      avatar: user?.avatar || ""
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
