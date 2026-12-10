#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
install -d -m 0755 .runtime
tag=b13044
archive=llama-$tag-bin-ubuntu-x64.tar.gz
weights=Qwen3-0.6B-Q4_0.gguf
revision=afe8ad3577aa22500b3cd1c880f153b3b0e1cae8
archive_hash=b4f4c9a1b3150917a5d2c4b2242bd6ae89f2f64723cf43eb738623b0fa685562
model_hash=da2572f16c06133561ce56accaa822216f2391ef4d37fba427801cd6736417d4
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
fetch model.gguf "$model_hash" "https://huggingface.co/ggml-org/Qwen3-0.6B-GGUF/resolve/$revision/$weights"
if [ ! -x "llama-$tag/llama-server" ]; then
    staging=$(mktemp -d .llama-stage.XXXXXX)
    trap 'rm -rf "$staging"' EXIT HUP INT TERM
    tar -xzf "$archive" -C "$staging"
    test -x "$staging/llama-$tag/llama-server"
    mv -T "$staging/llama-$tag" "llama-$tag"
fi
