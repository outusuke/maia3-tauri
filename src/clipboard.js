// the webview blocks navigator.clipboard, so go through the native plugin when it's there
// runs inside the click itself, so it works where the native plugin can't write (GNOME Wayland)
function copyFromPage(text) {
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.style.cssText = "position:fixed;opacity:0";
  document.body.append(box);
  box.select();
  const copied = document.execCommand("copy");
  box.remove();
  return copied;
}

const clip = {
  async read() {
    const native = window.__TAURI__?.clipboardManager;
    if (native?.readText) {
      try { const t = await native.readText(); if (t) return t; } catch {}
    }
    const invoke = window.__TAURI__?.core?.invoke;
    if (invoke) {
      try { const t = await invoke("read_clipboard_fallback"); if (t) return t; } catch {}
    }
    return navigator.clipboard.readText();
  },
  async write(text) {
    if (copyFromPage(text)) return;
    const native = window.__TAURI__?.clipboardManager;
    if (native?.writeText) return native.writeText(text);
    return navigator.clipboard.writeText(text);
  },
};
