#!/bin/sh
# Pinned third-party Qwen3-0.6B GGUF conversions (Apache-2.0).
# Published LFS hashes: https://huggingface.co/api/models/unsloth/Qwen3-0.6B-GGUF/revision/50968a4468ef4233ed78cd7c3de230dd1d61a56b?blobs=true
set -eu
dest=${1:?artifact directory}
mkdir -p "$dest"
revision=50968a4468ef4233ed78cd7c3de230dd1d61a56b
fetch() {
  name=$1; hash=$2
  file="$dest/Qwen3-0.6B-$name.gguf"
  if printf '%s  %s\n' "$hash" "$file" | sha256sum -c --status; then return; fi
  curl -fsSL --retry 3 --max-time 600 "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/$revision/Qwen3-0.6B-$name.gguf" -o "$file.part"
  printf '%s  %s\n' "$hash" "$file.part" | sha256sum -c
  mv "$file.part" "$file"
}
fetch Q4_K_M ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a
fetch IQ4_NL f1b14e28a6de64f21672ddf2c8f24736c389da4c64ebf024b1204f4f43a4fd71
fetch Q3_K_M 30bb9f9222cf58c076277879881a24e7127a10be32076d76d8c70f8defc01f5d
# Unsloth's importance matrix and BF16 source, to requantize a merged adapter the way the live IQ4_NL was made.
fetch_raw() {
  name=$1; hash=$2; file="$dest/$name"
  if printf '%s  %s\n' "$hash" "$file" | sha256sum -c --status; then return; fi
  curl -fsSL --retry 3 --max-time 900 "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/$revision/$name" -o "$file.part"
  printf '%s  %s\n' "$hash" "$file.part" | sha256sum -c
  mv "$file.part" "$file"
}
fetch_raw imatrix_unsloth.dat 8eeffbe08370c5cc1a27adb534ff7940094691b18d406f7bb624f3fc0e08f39e
fetch_raw Qwen3-0.6B-BF16.gguf f9c9f1d3c1e21755b82d4e165f88dbbbd4355646d632fb5d6cef7c66ed4ee04e
