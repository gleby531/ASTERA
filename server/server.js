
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

// ===============================
// ASTERA CONFIGURATION
// ===============================

const PORT = process.env.PORT || 3000;

const SECRET = process.env.JWT_SECRET;

if (!SECRET && process.env.NODE_ENV === "production") {
  throw new Error("JWT_SECRET must be configured in production");
}

if (!SECRET) {
  console.warn("WARNING: Using development JWT secret");
}

const JWT_SECRET =
  SECRET || "astera-local-development-secret-change-me";

// Add your deployed frontend URL to CORS_ORIGIN on Render.
// Example: https://astera-client.onrender.com
const allowedOrigins = (
  process.env.CORS_ORIGIN || "http://localhost:5173"
)
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    callback(new Error("Origin not allowed by CORS"));
  },
  methods: ["GET", "POST", "PUT", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "1mb" }));

// ===============================
// STORAGE
// ===============================

// On Render, set ASTERA_DATA_DIR=/var/data
// and attach a persistent disk mounted at /var/data.

const dataDir =
  process.env.ASTERA_DATA_DIR || __dirname;

fs.mkdirSync(dataDir, { recursive: true });

const databasePath = path.join(dataDir, "astera.db");
const uploadDir = path.join(dataDir, "uploads");

fs.mkdirSync(uploadDir, { recursive: true });

const db = new Database(databasePath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

app.use("/uploads", express.static(uploadDir));

// ===============================
// SOCKET.IO
// ===============================

const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"]
  }
});

// ===============================
// DATABASE
// ===============================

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

const userColumns = db
  .prepare("PRAGMA table_info(users)")
  .all();

const columnNames = userColumns.map(column => column.name);

if (!columnNames.includes("avatar")) {
  db.exec("ALTER TABLE users ADD COLUMN avatar TEXT");
}

if (!columnNames.includes("status")) {
  db.exec(
    "ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'На связи'"
  );
}

if (!columnNames.includes("about")) {
  db.exec(
    "ALTER TABLE users ADD COLUMN about TEXT DEFAULT ''"
  );
}

// ===============================
// HEALTH CHECK
// ===============================

app.get("/", (req, res) => {
  res.json({
    name: "ASTERA",
    status: "online",
    message: "ASTERA server is running"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// ===============================
// AUTHENTICATION
// ===============================

function authenticate(req, res, next) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Необходим вход в аккаунт"
    });
  }

  try {
    req.user = jwt.verify(
      header.slice(7),
      JWT_SECRET
    );

    next();
  } catch {
    return res.status(401).json({
      error: "Сессия истекла. Войди снова."
    });
  }
}

// ===============================
// REGISTER
// ===============================

app.post("/api/register", async (req, res) => {
  try {
    const username =
      typeof req.body.username === "string"
        ? req.body.username.trim()
        : "";

    const password =
      typeof req.body.password === "string"
        ? req.body.password
        : "";

    if (
      !username ||
      username.length > 30 ||
      password.length < 6 ||
      password.length > 128
    ) {
      return res.status(400).json({
        error: "Укажи имя до 30 символов и пароль от 6 до 128 символов"
      });
    }

    const hash = await bcrypt.hash(password, 10);

    const result = db.prepare(`
      INSERT INTO users (username, password)
      VALUES (?, ?)
    `).run(username, hash);

    const token = jwt.sign(
      {
        id: result.lastInsertRowid,
        username
      },
      JWT_SECRET
    );

    res.json({
      token,
      username
    });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({
        error: "Такое имя уже занято"
      });
    }

    console.error("Register error:", error);

    res.status(500).json({
      error: "Ошибка регистрации"
    });
  }
});

// ===============================
// LOGIN
// ===============================

app.post("/api/login", async (req, res) => {
  try {
    const username =
      typeof req.body.username === "string"
        ? req.body.username.trim()
        : "";

    const password =
      typeof req.body.password === "string"
        ? req.body.password
        : "";

    const user = db.prepare(`
      SELECT * FROM users WHERE username = ?
    `).get(username);

    if (
      !user ||
      !(await bcrypt.compare(password, user.password))
    ) {
      return res.status(401).json({
        error: "Неверное имя или пароль"
      });
    }

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username
      },
      JWT_SECRET
    );

    res.json({
      token,
      username: user.username
    });
  } catch (error) {
    console.error("Login error:", error);

    res.status(500).json({
      error: "Ошибка входа"
    });
  }
});

// ===============================
// PROFILE
// ===============================

app.get("/api/profile", authenticate, (req, res) => {
  const profile = db.prepare(`
    SELECT username, avatar, status, about
    FROM users
    WHERE id = ?
  `).get(req.user.id);

  if (!profile) {
    return res.status(404).json({
      error: "Профиль не найден"
    });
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

// ===============================
// AVATAR UPLOAD
// ===============================

const storage = multer.diskStorage({
  destination: (req, file, callback) => {
    callback(null, uploadDir);
  },

  filename: (req, file, callback) => {
    const extension =
      path.extname(file.originalname).toLowerCase();

    callback(
      null,
      `avatar-${req.user.id}-${Date.now()}${extension}`
    );
  }
});

const upload = multer({
  storage,

  limits: {
    fileSize: 5 * 1024 * 1024
  },

  fileFilter: (req, file, callback) => {
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif"
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      return callback(
        new Error("Разрешены только JPG, PNG, WEBP и GIF")
      );
    }

    callback(null, true);
  }
});

app.post(
  "/api/profile/avatar",
  authenticate,
  (req, res) => {
    upload.single("avatar")(req, res, error => {
      if (error) {
        return res.status(400).json({
          error: error.message ||
            "Не удалось загрузить изображение"
        });
      }

      if (!req.file) {
        return res.status(400).json({
          error: "Выбери изображение"
        });
      }

      const old = db.prepare(`
        SELECT avatar FROM users WHERE id = ?
      `).get(req.user.id);

      const avatar = `/uploads/${req.file.filename}`;

      db.prepare(`
        UPDATE users SET avatar = ? WHERE id = ?
      `).run(avatar, req.user.id);

      if (old && old.avatar) {
        const oldPath = path.join(
          uploadDir,
          path.basename(old.avatar)
        );

        if (fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }

      res.json({ avatar });
    });
  }
);

// ===============================
// MESSAGES
// ===============================

app.get(
  "/api/messages/:channel",
  authenticate,
  (req, res) => {
    const channel = req.params.channel.slice(0, 50);

    const messages = db.prepare(`
      SELECT * FROM messages
      WHERE channel = ?
      ORDER BY id ASC
      LIMIT 100
    `).all(channel);

    res.json(messages);
  }
);

// ===============================
// REAL-TIME CHAT
// ===============================

// Compatibility with the existing frontend.
// Before public launch, Socket.IO must also
// authenticate users with their JWT tokens.

io.on("connection", socket => {
  socket.on("join-channel", channel => {
    if (
      typeof channel !== "string" ||
      !channel.trim()
    ) {
      return;
    }

    for (const room of socket.rooms) {
      if (room !== socket.id) {
        socket.leave(room);
      }
    }

    socket.join(channel.trim().slice(0, 50));
  });

  socket.on("send-message", data => {
    if (
      !data ||
      typeof data.username !== "string" ||
      typeof data.channel !== "string" ||
      typeof data.content !== "string"
    ) {
      return;
    }

    const username = data.username.trim().slice(0, 30);
    const channel = data.channel.trim().slice(0, 50);
    const content = data.content.trim().slice(0, 2000);

    if (!username || !channel || !content) {
      return;
    }

    if (!socket.rooms.has(channel)) {
      return;
    }

    try {
      const result = db.prepare(`
        INSERT INTO messages (username, channel, content)
        VALUES (?, ?, ?)
      `).run(username, channel, content);

      const message = {
        id: result.lastInsertRowid,
        username,
        channel,
        content,
        created_at: new Date().toISOString()
      };

      io.to(channel).emit("new-message", message);
    } catch (error) {
      console.error("Message error:", error);
    }
  });
});

// ===============================
// SERVER START
// ===============================

server.listen(PORT, "0.0.0.0", () => {
  console.log(`ASTERA server running on port ${PORT}`);
  console.log(`Database: ${databasePath}`);
  console.log(`Uploads: ${uploadDir}`);
});

// ===============================
// GRACEFUL SHUTDOWN
// ===============================

function shutdown() {
  console.log("Shutting down ASTERA...");

  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
