export async function fileHealth({ $, esc, show, call }) {
  show(
    "health",
    "文件健康检查",
    '<div id="healthView">正在逐个校验 PDF 内容…</div>',
  );
  const view = $("healthView");
  try {
    const { total, unavailable, results } = await call("fileHealth");
    if (!view.isConnected) return;
    view.innerHTML =
      "<p>已检查 " +
      total +
      " 篇 · 无可用原文 " +
      unavailable +
      " 篇 · 需核对 " +
      results.length +
      ' 篇</p><small>仅检查登记的路径，不会修改或删除文件。相同内容的多份副本也可能是备用来源。</small><div id="healthRows"></div><button class="border" id="moreHealth">显示更多</button>';
    let offset = 0;
    const more = $("moreHealth"),
      rows = $("healthRows");
    more.onclick = () => {
      for (const { id, title, valid, issues } of results.slice(
        offset,
        offset + 50,
      )) {
        const row = document.createElement("section");
        row.className = "block";
        row.innerHTML =
          "<strong>" +
          esc(title) +
          "</strong><p>" +
          (valid.length > 1
            ? "相同内容 · " + valid.length + " 份"
            : valid.length
              ? "有可用来源"
              : "待重新定位") +
          "</p>" +
          issues
            .map((x) => "<p>" + esc(x.reason) + " · " + esc(x.file) + "</p>")
            .join("") +
          valid.map((file) => "<p>可用 · " + esc(file) + "</p>").join("");
        if (!valid.length) {
          const button = document.createElement("button");
          button.className = "border";
          button.textContent = "重新定位";
          button.onclick = async () => {
            button.disabled = true;
            try {
              if (await call("locatePdf", { id })) {
                button.textContent = "已验证新来源";
                return;
              }
            } catch (err) {
              button.textContent = err.message + " · 重试";
            }
            button.disabled = false;
          };
          row.append(button);
        }
        rows.append(row);
      }
      offset += 50;
      more.hidden = offset >= results.length;
    };
    more.onclick();
  } catch (err) {
    view.textContent = err.message;
  }
}
