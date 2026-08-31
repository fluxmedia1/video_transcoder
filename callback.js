// callback.js
const axios = require("axios");
const crypto = require("crypto");

const ECS_SECRET = process.env.ECS_CALLBACK_SECRET;

function signPayload(body, timestamp) {
  const payload = `${timestamp}.${body}`;
  return crypto.createHmac("sha256", ECS_SECRET).update(payload).digest("hex");
}

// Retry transient callback failures with exponential backoff. The signature is
// re-computed each attempt because the backend enforces a 5-minute timestamp skew.
async function postSignedWithRetry(url, bodyObj, { attempts = 4, baseDelayMs = 2000 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const body = JSON.stringify(bodyObj);
    const timestamp = Date.now().toString();
    const signature = signPayload(body, timestamp);
    try {
      const response = await axios.post(url, bodyObj, {
        headers: {
          "Content-Type": "application/json",
          "X-ECS-Signature": signature,
          "X-ECS-Timestamp": timestamp,
        },
        timeout: 15000,
      });
      return response;
    } catch (err) {
      lastErr = err;
      const status = err.response?.status;
      console.error(`Callback attempt ${attempt}/${attempts} failed (${status || err.message})`);
      // 4xx (other than 429) won't succeed on retry
      if (status && status >= 400 && status < 500 && status !== 429) break;
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** (attempt - 1)));
      }
    }
  }
  throw lastErr;
}

async function sendProcessing(callbackBaseUrl, videoId) {
  console.log("=== Sending Processing Status ===");
  console.log("CALLBACK_BASE_URL =", callbackBaseUrl);
  console.log("Video ID:", videoId);
  console.log("URL:", `${callbackBaseUrl}/${videoId}/processing`);
  
  try {
    const response = await postSignedWithRetry(`${callbackBaseUrl}/${videoId}/processing`, {}, { attempts: 2 });
    console.log("=== Processing Status SUCCESS ===");
    console.log("Status:", response.status);
  } catch (err) {
    // Non-fatal: the completed/failed callback still settles the final state
    console.error("=== Processing Status FAILED ===");
    console.error("Status:", err.response?.status);
    console.error("Error Message:", err.message);
  }
}

async function sendCompletion(callbackBaseUrl, videoId, variants, metadata = {}) {
  console.log("=== Sending Completion Status ===");
  console.log("CALLBACK_BASE_URL =", callbackBaseUrl);
  console.log("Video ID (raw):", videoId);
  console.log("Video ID (type):", typeof videoId);
  
  // FIX: Parse videoId correctly - it might be a string like "test123" or "123"
  let numericVideoId;
  if (typeof videoId === 'string' && !isNaN(videoId)) {
    // If it's a numeric string like "123"
    numericVideoId = Number(videoId);
  } else if (typeof videoId === 'number') {
    // If it's already a number
    numericVideoId = videoId;
  } else {
    // If it's a non-numeric string like "test123", keep as null or handle error
    console.error("WARNING: videoId is not numeric:", videoId);
    numericVideoId = null;
  }
  
  console.log("Video ID (numeric):", numericVideoId);
  
  const bodyObj = {
    videoId: numericVideoId,
    variants: variants.map((v) => ({
      quality: v.name,
      s3Key: v.s3Key,
      url: `https://${process.env.S3_PROCESSED_BUCKET}.s3.amazonaws.com/${v.s3Key}`,
      contentType: v.contentType || "video/mp4"
    })),
    durationSeconds: metadata.durationSeconds ?? null,
    sourceResolution: metadata.sourceResolution ?? null
  };

  console.log("URL:", `${callbackBaseUrl}/${videoId}/completed`);
  console.log("Body:", JSON.stringify(bodyObj));

  // A lost completion callback would strand the video in PROCESSING, so this
  // one retries and, if it still fails, throws — the task then exits non-zero.
  const response = await postSignedWithRetry(`${callbackBaseUrl}/${videoId}/completed`, bodyObj);
  console.log("=== Callback SUCCESS ===");
  console.log("Status:", response.status);
  console.log("Response:", JSON.stringify(response.data));
}

async function sendFailure(callbackBaseUrl, videoId) {
  console.log("=== Sending Failure Status ===");
  console.log("CALLBACK_BASE_URL =", callbackBaseUrl);
  
  console.log("URL:", `${callbackBaseUrl}/${videoId}/failed`);

  try {
    // Sign the same "{}" body that is actually sent (signing "" here used to
    // make every failure callback fail HMAC validation on the backend).
    const response = await postSignedWithRetry(`${callbackBaseUrl}/${videoId}/failed`, {});
    console.log("=== Failure Callback SUCCESS ===");
    console.log("Status:", response.status);
  } catch (err) {
    console.error("=== Failure Callback FAILED ===");
    console.error("Status:", err.response?.status);
    console.error("Error Message:", err.message);
  }
}

module.exports = { sendProcessing, sendCompletion, sendFailure };