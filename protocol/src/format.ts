// Preserve the published JSON layout. The Asset required list wraps, and a few short values are inline.
export function format(name: string, schema: object) {
  function print(value: unknown, key: string, indent: string, inline = false): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    const array = Array.isArray(value);
    const compact = inline || key === "anyOf" || key === "propertyNames" ||
      (key === "required" && name !== "Asset") || key === "enum" ||
      (name === "Location" && indent.length === 12); // Elevation and uncertainty in the two bearing alternatives.
    const next = indent + "  ";
    const start = compact ? (array ? "" : " ") : "\n" + next;
    const end = compact ? start : "\n" + indent;
    const fields = Object.entries(value).map(([field, child]) => {
      const item = print(child, field, next, compact);
      return array ? item : JSON.stringify(field) + ": " + item;
    });
    const body = start + fields.join(compact ? ", " : "," + start) + end;
    return array ? "[" + body + "]" : "{" + body + "}";
  }
  return print(schema, "", "") + "\n";
}
