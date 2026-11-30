// Expose only the fixed-host read used by existing shared-loadout subscriptions.
function mwiLoadoutReadShare(name) {
  const match = typeof name === "string" && /^([1-9]\d*)loadout([1-9]\d*)$/.exec(name);
  if (!match || !match.slice(1).every(value => Number.isSafeInteger(Number(value)))) {
    throw Error("配装分享地址无效。");
  }
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      url: "https://clipboard.im/api/clipboard/" + name,
      method: "GET", anonymous: true, nocache: true, redirect: "error", timeout: 12000,
      headers: { Accept: "application/json" },
      onload(response) {
        try {
          if (response.status < 200 || response.status >= 300) throw Error("剪贴板返回 HTTP " + response.status);
          if (response.responseText.length > 12000000) throw Error("剪贴板内容过大。");
          const data = JSON.parse(response.responseText);
          if (data.clip_name !== name || data.has_password !== false || !Array.isArray(data.files) ||
              data.files.length || !(data.text_content === null || typeof data.text_content === "string")) {
            throw Error("剪贴板已加密、含文件或格式不兼容。");
          }
          resolve(data.text_content ?? "");
        } catch (error) { reject(error); }
      },
      onerror: () => reject(Error("无法连接 clipboard.im，请检查网络或脚本权限。")),
      ontimeout: () => reject(Error("剪贴板请求超时。")),
      onabort: () => reject(Error("剪贴板请求已中断。"))
    });
  });
}
