function createIpcRegistry() {
  const handlers = new Map();
  function register(op, handler) {
    if (typeof op !== "string" || !op.trim())
      throw Error("Empty IPC operation");
    if (handlers.has(op)) throw Error("Duplicate IPC operation: " + op);
    handlers.set(op, handler);
  }
  function registerMany(map) {
    for (const [op, handler] of Object.entries(map)) register(op, handler);
  }
  function dispatch(op, args = {}, event) {
    if (!handlers.has(op)) throw Error("Unknown IPC operation: " + op);
    return handlers.get(op)(args, event);
  }
  let active = 0;
  function attach(ipcMain, channel, { isAllowedSender, locked = () => false }) {
    ipcMain.handle(channel, async (e, op, a = {}) => {
      if (!isAllowedSender(e.sender)) throw Error("访问被拒绝");
      if (locked()) throw Error("正在恢复文献库");
      active++;
      try {
        return await dispatch(op, a, e);
      } finally {
        active--;
      }
    });
  }
  return { register, registerMany, dispatch, attach, busy: () => active > 1 };
}
module.exports = { createIpcRegistry };
