import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const OUT_ZIP = path.join(ROOT, "botkeep-deploy.zip");

const INCLUDE_ITEMS = [
  "package.json",
  "package-lock.json",
  "server.js",
  "lib",
  "public",
  ".env.example",
];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function main() {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "botkeep-stage-"));

  try {
    const copied = [];
    for (const rel of INCLUDE_ITEMS) {
      const src = path.join(ROOT, rel);
      if (fs.existsSync(src)) {
        copyRecursive(src, path.join(stageDir, rel));
        copied.push(rel);
      }
    }

    if (fs.existsSync(OUT_ZIP)) {
      fs.unlinkSync(OUT_ZIP);
    }

    if (process.platform === "win32") {
      // Compress-Archive writes '\' separators, which Linux ZIP validators reject.
      // Use .NET ZipFile directly to guarantee POSIX '/' entry paths.
      const psScript = [
        "Add-Type -AssemblyName System.IO.Compression",
        "Add-Type -AssemblyName System.IO.Compression.FileSystem",
        `$stage = '${stageDir.replace(/'/g, "''")}'`,
        `$out = '${OUT_ZIP.replace(/'/g, "''")}'`,
        "$zip = [System.IO.Compression.ZipFile]::Open($out, [System.IO.Compression.ZipArchiveMode]::Create)",
        "try {",
        "  Get-ChildItem -Path $stage -Recurse -File | ForEach-Object {",
        "    $rel = $_.FullName.Substring($stage.Length).TrimStart('\\', '/').Replace('\\', '/')",
        "    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null",
        "  }",
        "} finally { $zip.Dispose() }",
      ].join("; ");
      execFileSync("powershell", ["-NoProfile", "-Command", psScript], {
        stdio: "inherit",
      });
    } else {
      execFileSync("zip", ["-r", OUT_ZIP, "."], {
        cwd: stageDir,
        stdio: "inherit",
      });
    }

    const sizeKb = (fs.statSync(OUT_ZIP).size / 1024).toFixed(1);
    console.log(
      `[pack:botkeep] Created ${path.basename(OUT_ZIP)} (${sizeKb} KB) with: ${copied.join(", ")}`
    );
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
