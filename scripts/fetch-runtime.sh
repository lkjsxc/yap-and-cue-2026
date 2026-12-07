#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
install -d -m 0755 .runtime
tag=b13044
archive=llama-$tag-bin-ubuntu-x64.tar.gz
weights=LFM2.5-1.2B-Instruct-QAD-Q4_0.gguf
revision=8ed288026e23958ad9dfa92d53ed773a8eee7125
archive_hash=b4f4c9a1b3150917a5d2c4b2242bd6ae89f2f64723cf43eb738623b0fa685562
model_hash=bb741ebb106d543e9de114b843a3d3d73d51c74b5801e69da2abde821a0cb3e1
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
fetch model.gguf "$model_hash" "https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/$revision/$weights"
if [ ! -x "llama-$tag/llama-server" ]; then
    staging=$(mktemp -d .llama-stage.XXXXXX)
    trap 'rm -rf "$staging"' EXIT HUP INT TERM
    tar -xzf "$archive" -C "$staging"
    test -x "$staging/llama-$tag/llama-server"
    mv -T "$staging/llama-$tag" "llama-$tag"
fi
