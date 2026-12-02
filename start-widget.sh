#!/usr/bin/env bash
cd /home/bromidze/guppy-widget

# Закриваємо старі екземпляри, якщо зависли
fuser -k 1420/tcp 2>/dev/null
killall -9 guppy-widget 2>/dev/null

# Якщо є скомпільований релізний файл — запускаємо його миттєво, інакше tauri dev
if [ -f "./src-tauri/target/release/guppy-widget" ]; then
    ./src-tauri/target/release/guppy-widget
else
    npm run tauri dev
fi
