const express = require("express");
const cors = require("cors");
const multer = require("multer");
const fetch = require("node-fetch");

const app = express();
app.use(cors());
app.use(express.json({ limit: "15mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 }
});

let cachedAppCheckToken = "";
let cachedUserAgent = "Locket/1.80.0 (com.locket.Locket; build:1; iOS 18.0) Alamofire/5.8.1";
let cachedClientVersion = "iOS/FirebaseSDK/10.29.0/FirebaseCore-iOS";
let lastTokenUpdatedAt = null;

function getLocketHeaders() {
  const headers = {
    "User-Agent": cachedUserAgent,
    "X-Ios-Bundle-Identifier": "com.locket.Locket",
    "X-Client-Version": cachedClientVersion
  };
  if (cachedAppCheckToken) {
    headers["X-Firebase-AppCheck"] = cachedAppCheckToken;
  }
  return headers;
}

function extractUidFromToken(idToken, fallbackId) {
  try {
    const parts = idToken.split(".");
    if (parts.length < 2) return fallbackId;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(Buffer.from(base64, "base64").toString("utf8"));
    return payload.user_id || payload.sub || fallbackId;
  } catch (e) {
    return fallbackId;
  }
}

app.get("/", (req, res) => {
  res.json({
    status: "ok",
    has_appcheck_token: Boolean(cachedAppCheckToken),
    updated_at: lastTokenUpdatedAt,
    message: cachedAppCheckToken
      ? "Đã sẵn sàng đăng ảnh/video lên Locket!"
      : "Chưa có AppCheck Token. Hãy bật Shadowrocket và mở app Locket trên iPhone!"
  });
});

app.post("/api/update-appcheck", (req, res) => {
  const { token, userAgent, clientVersion } = req.body;
  if (token && typeof token === "string" && token.startsWith("eyJ")) {
    cachedAppCheckToken = token.trim();
    if (userAgent) cachedUserAgent = userAgent;
    if (clientVersion) cachedClientVersion = clientVersion;
    lastTokenUpdatedAt = new Date().toISOString();
    return res.json({ success: true, updated_at: lastTokenUpdatedAt });
  }
  return res.status(400).json({ error: "Token không hợp lệ" });
});

async function uploadToFirebaseStorage(bucket, token, path, buffer, contentType) {
  const headers = getLocketHeaders();
  const initUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket}/o?name=${encodeURIComponent(path)}`;
  const initRes = await fetch(initUrl, {
    method: "POST",
    headers: {
      ...headers,
      "Authorization": `Firebase ${token}`,
      "Content-Type": "application/json",
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": buffer.length.toString(),
      "X-Goog-Upload-Header-Content-Type": contentType
    },
    body: JSON.stringify({ name: path, contentType })
  });

  if (!initRes.ok) {
    const errText = await initRes.text();
    throw new Error(`Storage Init (${initRes.status}): ${errText}`);
  }

  const uploadUrl = initRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("Không nhận được X-Goog-Upload-URL");

  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      ...headers,
      "X-Goog-Upload-Command": "upload, finalize",
      "X-Goog-Upload-Offset": "0",
      "Content-Type": contentType
    },
    body: buffer
  });

  const putData = await putRes.json();
  if (!putRes.ok || !putData.downloadTokens) {
    throw new Error("Tải tệp lên Storage thất bại");
  }

  return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${putData.downloadTokens}`;
}

app.post("/api/post-locket", upload.fields([
  { name: "thumbnail", maxCount: 1 },
  { name: "video", maxCount: 1 }
]), async (req, res) => {
  try {
    const { idToken, localId, caption } = req.body;
    const thumbFile = req.files?.thumbnail?.[0];
    const videoFile = req.files?.video?.[0];

    if (!idToken || !thumbFile) {
      return res.status(400).json({ error: "Thiếu dữ liệu xác thực hoặc ảnh bìa!" });
    }

    if (!cachedAppCheckToken) {
      return res.status(403).json({
        error: "Server chưa có AppCheck Token! Hãy bật Shadowrocket và mở app Locket trên iPhone 1 lần."
      });
    }

    const verifiedUid = extractUidFromToken(idToken, localId);
    if (!verifiedUid) {
      return res.status(400).json({ error: "Không xác định được UID người dùng từ phiên đăng nhập!" });
    }

    const ts = Date.now();
    let videoUrl = null;

    if (videoFile) {
      const videoPath = `users/${verifiedUid}/moments/videos/${ts}_locket.mp4`;
      videoUrl = await uploadToFirebaseStorage(
        "locket-video",
        idToken,
        videoPath,
        videoFile.buffer,
        videoFile.mimetype || "video/mp4"
      );
    }

    const ext = thumbFile.mimetype === "image/webp" ? "webp" : "jpg";
    const thumbPath = `users/${verifiedUid}/moments/thumbnails/${ts}_locket.${ext}`;
    const thumbUrl = await uploadToFirebaseStorage(
      "locket-img",
      idToken,
      thumbPath,
      thumbFile.buffer,
      thumbFile.mimetype || "image/jpeg"
    );

    const payload = {
      data: {
        thumbnail_url: thumbUrl,
        caption: caption || "",
        sent_to_all: true
      }
    };
    if (videoUrl) payload.data.video_url = videoUrl;

    const postRes = await fetch("https://api.locketcamera.com/postMomentV2", {
      method: "POST",
      headers: {
        ...getLocketHeaders(),
        "Authorization": `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const postData = await postRes.json();
    if (!postRes.ok || postData.error) {
      return res.status(postRes.status).json({ error: postData.error?.message || "Lỗi đăng bài Locket" });
    }

    return res.json({ success: true, data: postData });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
