#!/bin/bash
set -euo pipefail
mkdir -p rust/bin
x86_64-w64-mingw32-clang++ -std=c++17 -Wall -Werror -Os -static -municode -Wl,--no-insert-timestamp -Wl,--dynamicbase,--nxcompat -s rust/point.cpp -o rust/bin/PairkitePoint.exe -lole32 -luuid -luser32
