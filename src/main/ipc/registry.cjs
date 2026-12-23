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
  function attach(ipcMain, channel, { isAllowedSender }) {
    ipcMain.handle(channel, async (e, op, a = {}) => {
      if (!isAllowedSender(e.sender)) throw Error("访问被拒绝");
      return dispatch(op, a, e);
    });
  }
  return { register, registerMany, dispatch, attach };
}
module.exports = { createIpcRegistry };
