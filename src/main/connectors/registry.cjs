function createConnectorRegistry() {
  const connectors = new Map();

  function register(connector) {
    if (!connector || typeof connector.id !== "string" || !connector.id.trim())
      throw Error("Connector requires a non-empty id");
    if (connectors.has(connector.id))
      throw Error("Duplicate connector: " + connector.id);
    if (typeof connector.label !== "string" || !connector.label.trim())
      throw Error("Connector requires a label: " + connector.id);
    if (!Array.isArray(connector.capabilities))
      throw Error("Connector requires capabilities array: " + connector.id);
    if (typeof connector.probe !== "function")
      throw Error("Connector requires probe(): " + connector.id);
    connectors.set(connector.id, connector);
  }

  function get(id) {
    return connectors.get(id) || null;
  }

  function list() {
    return [...connectors.values()].map(({ id, label, capabilities }) => ({
      id,
      label,
      capabilities: [...capabilities],
    }));
  }

  return { register, get, list };
}

module.exports = { createConnectorRegistry };
