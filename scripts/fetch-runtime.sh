#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
install -d -m 0755 .runtime
tag=b13044
archive=llama-$tag-bin-ubuntu-x64.tar.gz
weights=Qwen3-0.6B-IQ4_NL.gguf
revision=50968a4468ef4233ed78cd7c3de230dd1d61a56b
archive_hash=b4f4c9a1b3150917a5d2c4b2242bd6ae89f2f64723cf43eb738623b0fa685562
model_hash=f1b14e28a6de64f21672ddf2c8f24736c389da4c64ebf024b1204f4f43a4fd71
cd .runtime
fetch() {
    path=$1
    sha=$2
    url=$3
    if ! printf '%s  %s\n' "$sha" "$path" | sha256sum -c --status; then
        curl -fsSL --retry 3 -o "$path.part" "$url"
        printf '%s  %s\n' "$sha" "$path.part" | sha256sum -c
        mv "$path.part" "$path"
    fi
}
fetch "$archive" "$archive_hash" "https://github.com/ggml-org/llama.cpp/releases/download/$tag/$archive"
fetch model.gguf "$model_hash" "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/$revision/$weights"
if [ ! -x "llama-$tag/llama-server" ]; then
    staging=$(mktemp -d .llama-stage.XXXXXX)
    trap 'rm -rf "$staging"' EXIT HUP INT TERM
    tar -xzf "$archive" -C "$staging"
    test -x "$staging/llama-$tag/llama-server"
    mv -T "$staging/llama-$tag" "llama-$tag"
fi
