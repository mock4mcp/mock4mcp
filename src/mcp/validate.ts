/** Minimal JSON Schema validation: enough to give clients realistic argument errors. */
type Schema = Record<string, unknown>;

export function validateArgs(schema: unknown, value: unknown, path = "arguments"): string[] {
  if (!schema || typeof schema !== "object") return [];
  const s = schema as Schema;
  const errs: string[] = [];
  const type = s.type as string | string[] | undefined;

  if (value === undefined) return errs;
  if (type) {
    const types = Array.isArray(type) ? type : [type];
    if (!types.some((t) => isType(value, t))) {
      return [`${path} must be ${types.join(" or ")}`];
    }
  }
  if (Array.isArray(s.enum) && !s.enum.includes(value as never)) {
    errs.push(`${path} must be one of: ${s.enum.join(", ")}`);
  }
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) errs.push(`${path} must be >= ${s.minimum}`);
    if (typeof s.maximum === "number" && value > s.maximum) errs.push(`${path} must be <= ${s.maximum}`);
  }
  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) errs.push(`${path} must have at least ${s.minLength} characters`);
    if (s.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.replace(/^.*<|>$/g, ""))) errs.push(`${path} must be an email address`);
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) errs.push(`${path} must have at least ${s.minItems} item(s)`);
    if (typeof s.maxItems === "number" && value.length > s.maxItems) errs.push(`${path} must have at most ${s.maxItems} items`);
    if (s.items) value.forEach((v, i) => errs.push(...validateArgs(s.items, v, `${path}[${i}]`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const req of (s.required as string[]) ?? []) {
      if (obj[req] === undefined || obj[req] === null) errs.push(`${path}.${req} is required`);
    }
    const props = (s.properties ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) errs.push(...validateArgs(props[k], v, `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}.${k} is not allowed`);
    }
  }
  return errs;
}

function isType(v: unknown, t: string): boolean {
  switch (t) {
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "boolean": return typeof v === "boolean";
    case "array": return Array.isArray(v);
    case "object": return !!v && typeof v === "object" && !Array.isArray(v);
    case "null": return v === null;
    default: return true;
  }
}
