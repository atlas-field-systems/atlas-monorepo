/** Own keys of the label and style tables defined by the Interface. */
export function keys<T extends object>(table: T) {
  const names: Extract<keyof T, string>[] = [];
  for (const key in table) if (Object.hasOwn(table, key)) names.push(key);
  return names;
}
