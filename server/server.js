
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const Database = require("better-sqlite3");
const http = require("http");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "http://localhost:5173",
    methods: ["GET", "POST"]
  }
});

const db = new Database("astera.db");
const SECRET = process.env.JWT_SECRET || "change-this-secret-before-production";

const uploadDir = path.join(__dirname, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });

app.use(cors({ origin: "http://localhost:5173" }));
app.use(express.json());
app.use("/uploads", express.static(uploadDir));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    channel TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

const userColumns = db.prepare("PRAGMA table_info(users)").all();
const columnNames = userColumns.map(column => column.name);

if (!columnNames.includes("avatar")) {
  db.exec("ALTER TABLE users ADD COLUMN avatar TEXT");
}

if (!columnNames.includes("status")) {
  db.exec("ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'На связи'");
}

if (!columnNames.includes("about")) {
  db.exec("ALTER TABLE users ADD COLUMN about TEXT DEFAULT ''");
}

const storage = multer.diskStorage({
  destination: (req, file, callback) => {
    callback(null, uploadDir);
  },
  filename: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `avatar-${req.user.id}-${Date.now()}${extension}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024
  },
  fileFilter: (req, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype)) {
      return callback(new Error("Разрешены только JPG, PNG, WEBP и GIF"));
    }
    callback(null, true);
  }
});

function authenticate(req, res, next) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Необходим вход в аккаунт" });
  }

  try {
    req.user = jwt.verify(header.slice(7), SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Сессия истекла. Войди снова." });
  }
}

app.post("/api/register", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password || password.length < 6) {
      return res.status(400).json({
        error: "Укажи имя и пароль минимум из 6 символов"
      });
    }

    const hash = await bcrypt.hash(password, 10);

    const result = db.prepare(
      "INSERT INTO users (username, password) VALUES (?, ?)"
    ).run(username.trim(), hash);

    const token = jwt.sign(
      { id: result.lastInsertRowid, username: username.trim() },
      SECRET
    );

    res.json({ token, username: username.trim() });
  } catch {
    res.status(400).json({ error: "Такое имя уже занято" });
  }
});

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body;

  const user = db.prepare(
    "SELECT * FROM users WHERE username = ?"
  ).get(username);

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ error: "Неверное имя или пароль" });
  }

  const token = jwt.sign(
    { id: user.id, username: user.username },
    SECRET
  );

  res.json({ token, username: user.username });
});

app.get("/api/profile", authenticate, (req, res) => {
  const profile = db.prepare(
    "SELECT username, avatar, status, about FROM users WHERE id = ?"
  ).get(req.user.id);

  if (!profile) {
    return res.status(404).json({ error: "Профиль не найден" });
  }

  res.json(profile);
});

app.put("/api/profile", authenticate, (req, res) => {
  const { status, about } = req.body;

  db.prepare(`
    UPDATE users
    SET status = ?, about = ?
    WHERE id = ?
  `).run(
    String(status || "На связи").slice(0, 40),
    String(about || "").slice(0, 300),
    req.user.id
  );

  res.json({ success: true });
});

app.post(
  "/api/profile/avatar",
  authenticate,
  (req, res) => {
    upload.single("avatar")(req, res, (error) => {
      if (error) {
        return res.status(400).json({
          error: error.message || "Не удалось загрузить изображение"
        });
      }

      if (!req.file) {
        return res.status(400).json({ error: "Выбери изображение" });
      }

      const old = db.prepare(
        "SELECT avatar FROM users WHERE id = ?"
      ).get(req.user.id);

      const avatar = `/uploads/${req.file.filename}`;

      db.prepare(
        "UPDATE users SET avatar = ? WHERE id = ?"
      ).run(avatar, req.user.id);

      if (old && old.avatar) {
        const oldPath = path.join(uploadDir, path.basename(old.avatar));
        if (fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }

      res.json({ avatar });
    });
  }
);

app.get("/api/messages/:channel", (req, res) => {
  const messages = db.prepare(
    "SELECT * FROM messages WHERE channel = ? ORDER BY id ASC LIMIT 100"
  ).all(req.params.channel);

  res.json(messages);
});

io.on("connection", (socket) => {
  socket.on("join-channel", (channel) => {
    if (typeof channel !== "string") return;

    for (const room of socket.rooms) {
      if (room !== socket.id) socket.leave(room);
    }

    socket.join(channel);
  });

  socket.on("send-message", (data) => {
    if (
      !data ||
      typeof data.username !== "string" ||
      typeof data.channel !== "string" ||
      typeof data.content !== "string"
    ) return;

    const username = data.username.trim().slice(0, 30);
    const channel = data.channel.trim().slice(0, 50);
    const content = data.content.trim().slice(0, 2000);

    if (!username || !channel || !content) return;

    const result = db.prepare(
      "INSERT INTO messages (username, channel, content) VALUES (?, ?, ?)"
    ).run(username, channel, content);

    const message = {
      id: result.lastInsertRowid,
      username,
      channel,
      content,
      created_at: new Date().toISOString()
    };

    io.to(channel).emit("new-message", message);
  });
});

const PORT = 3000;

server.listen(PORT, () => {
  console.log(`ASTERA server запущен: http://localhost:${PORT}`);
});
