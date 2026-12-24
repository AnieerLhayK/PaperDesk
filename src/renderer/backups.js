const labels = {
  light: "轻量",
  standard: "标准",
  full: "完整",
  legacy: "旧格式",
  invalid: "损坏",
};
const size = (n) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + " GB"
    : (n / 1048576).toFixed(2) + " MB";
export function mountBackups({ $, esc, call, show, flash }) {
  let gen = 0;
  return async function open() {
    const serial = ++gen;
    show(
      "backups",
      "备份与恢复",
      '<div id="backupView">正在读取备份历史…</div>',
    );
    const view = $("backupView"),
      active = () => view.isConnected && $("modal").open && serial === gen;
    const ops = (op, args = {}) => call("backups", { op, ...args });
    const { items, backups, plan, warning } = await ops("history");
    if (!active()) return;
    view.innerHTML =
      "<small>" +
      esc(backups) +
      '</small><h3>自动备份 · 轻量</h3><div class="row"><select aria-label="自动备份周期" id="days"><option value="0">关闭</option><option value="1">每天</option><option value="7">每周</option></select><select aria-label="备份上限" id="limit"><option value="7">最多 7 份</option><option value="30">最多 30 份</option></select><button class="border" id="schedule">保存计划</button></div><p id="planStatus"></p><small>首次启用即检查。仅保存阅读数据，不含 PDF。达到上限后暂停，旧备份不会被删除。</small><h3>手动备份</h3><div class="row"><select id="backupMode"><option value="light">轻量 · 仅阅读数据</option><option selected value="standard">标准 · 含库内 PDF</option><option value="full">完整 · 含外部 PDF</option></select><button id="estimateBackup" class="border">检查空间</button><button id="saveBackup" class="primary">创建备份</button></div><p id="backupNotice"></p><h3>备份历史</h3><div id="history">' +
      (items
        .map(
          (x, j) =>
            '<div class="row"><span>' +
            esc(x.id) +
            (x.automatic ? " · 自动" : "") +
            " · " +
            esc(labels[x.mode] || "未知") +
            (x.count != null
              ? " · " + Number(x.count) + " 篇 · PDF " + size(x.bytes)
              : "") +
            '</span><div class="space"></div>' +
            (["light", "standard", "full"].includes(x.mode)
              ? '<button class="border" data-index="' +
                j +
                '">校验与恢复</button>'
              : "请查看恢复说明") +
            "</div>",
        )
        .join("") || "尚无备份") +
      '</div><section id="restoreInfo"></section>';
    const mode = $("backupMode"),
      note = $("backupNotice"),
      panel = $("restoreInfo");
    $("days").value = plan?.days || 0;
    $("limit").value = plan?.limit || 7;
    const last = items.find((x) => x.automatic);
    $("planStatus").textContent =
      warning ||
      (last
        ? "最近自动备份：" + new Date(last.automatic).toLocaleString()
        : "尚无自动备份");
    let ready;
    mode.onchange = () => {
      ready = null;
      note.textContent =
        mode.value === "light"
          ? "不含 PDF。恢复时匹配已有原件。"
          : mode.value === "full"
            ? "将复制所有可用原件，缺失时停止。"
            : "默认模式。外部 PDF 只保存引用关系。";
    };
    mode.onchange();
    view.onclick = async (e) => {
      const btn = e.target.closest("button");
      if (!btn || view.inert) return;
      view.inert = true;
      try {
        if (btn.id === "schedule") {
          $("planStatus").textContent = "正在保存计划并检查到期备份…";
          await ops("schedule", {
            days: Number($("days").value),
            limit: Number($("limit").value),
          });
          if (active()) await open();
          return;
        }
        if (btn.id === "estimateBackup" || btn.id === "saveBackup") {
          const stat = await ops("estimate", { mode: mode.value });
          if (!active()) return;
          note.textContent =
            "预计至少 " +
            size(stat.size) +
            " · 可用 " +
            size(stat.available) +
            " · 包含 " +
            stat.count +
            " 份 PDF";
          if (stat.missing.length) {
            note.textContent += " · 缺少：" + stat.missing.join("、");
            return;
          }
          if (stat.available < stat.size) throw Error("磁盘空间不足");
          if (btn.id === "saveBackup") {
            if (mode.value === "full" && ready !== stat.size) {
              ready = stat.size;
              note.textContent += "。再次点击创建完整备份。";
              return;
            }
            await call("backup", { mode: mode.value });
            if (active()) {
              flash("备份已完成");
              await open();
            }
          }
        } else if (btn.dataset.index != null) {
          const id = items[+btn.dataset.index].id;
          panel.textContent = "校验中…";
          const result = await ops("preview", { id });
          if (!active()) return;
          panel.innerHTML =
            "<strong>" +
            esc(id) +
            " · 校验通过</strong><p>恢复 " +
            result.count +
            " 篇，随包 " +
            result.packed +
            " 份原件，待重新定位 " +
            result.missing.length +
            " 篇。</p>" +
            result.missing
              .map((x) => "<div>" + esc(x.title) + "</div>")
              .join("") +
            '<p>将保留当前库并重启，暂停历史任务和同步。</p><button id="confirmRestore" class="warn">恢复整库…</button>';
          panel.scrollIntoView({ block: "nearest" });
          $("confirmRestore").onclick = async (ev) => {
            ev.stopPropagation();
            view.inert = true;
            try {
              await ops("restore", { id, token: result.token });
            } catch (err) {
              flash(err.message);
            } finally {
              view.inert = false;
            }
          };
        }
      } catch (err) {
        if (active()) {
          note.textContent = err.message;
          panel.textContent = "";
        }
      } finally {
        view.inert = false;
      }
    };
  };
}
