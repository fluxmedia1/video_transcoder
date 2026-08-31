// ffprobe.js — probe source metadata so we can skip upscaling and report
// duration/resolution back to the backend.
const { execFileSync } = require("child_process");

function probe(inputPath) {
  try {
    const out = execFileSync("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height",
      "-show_entries", "format=duration",
      "-of", "json",
      inputPath
    ], { encoding: "utf8" });

    const data = JSON.parse(out);
    const stream = (data.streams && data.streams[0]) || {};
    const duration = data.format && data.format.duration ? parseFloat(data.format.duration) : null;

    return {
      width: stream.width || null,
      height: stream.height || null,
      durationSeconds: Number.isFinite(duration) ? Math.round(duration * 100) / 100 : null
    };
  } catch (err) {
    console.warn("ffprobe failed, continuing without source metadata:", err.message);
    return { width: null, height: null, durationSeconds: null };
  }
}

module.exports = { probe };
